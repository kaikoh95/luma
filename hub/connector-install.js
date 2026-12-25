// @ts-check
// Luma adds itself to a program of this computer through the program's own command. It is run only by the commit of
// the owner's press in the Mac app (hub/connector-setup.js). An entry named luma that stands is kept.
import {execFile} from 'node:child_process'
import {findFile} from './program-places.js'
import {environment} from './program-run.js'

export const INSTALLABLE = ['claude', 'codex', 'gemini']
const RUN_MS = 20000
const ABSENT = /no mcp server|not found/i

const get = ['mcp', 'get', 'luma']
/** @param {string} node @param {string} script */
const commands = (node, script) => ({
  claude: {get, add: ['mcp', 'add', '--scope', 'user', 'luma', '--', node, script, '--as', 'claude']},
  codex: {get, add: ['mcp', 'add', 'luma', '--', node, script, '--as', 'codex']},
  // Gemini has no get, so its list is read.
  gemini: {get: ['mcp', 'list'], add: ['mcp', 'add', '--scope', 'user', 'luma', node, script, '--', '--as', 'gemini']}
})

/**
 * @param {string} file
 * @param {string[]} args
 * @param {string} home
 * @returns {Promise<{code: number, out: string}>}
 */
function runFile(file, args, home) {
  const env = environment(file, home)
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
    const given = process.env[key]
    if (given) env[key] = given
  }
  return new Promise(resolve => {
    const options = {env, cwd: home, timeout: RUN_MS, maxBuffer: 1 << 20}
    execFile(file, args, options, (error, stdout, stderr) =>
      resolve({code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, out: `${stdout}\n${stderr}`})
    ).stdin?.end()
  })
}

export function createInstaller({find = findFile, run = runFile} = {}) {
  return {
    /** The programs that are on this computer. */
    async installed() {
      const found = await Promise.all(INSTALLABLE.map(async name => ((await find(name)) ? name : null)))
      return found.filter(Boolean)
    },
    /** @param {string} name */
    find: name => find(name),
    /**
     * True where the program has an entry named luma after this, whether it was there or is new.
     * @param {'claude' | 'codex' | 'gemini'} name
     * @param {{file: string, home: string}} program
     * @param {{node: string, script: string}} launcher
     */
    async add(name, {file, home}, {node, script}) {
      const command = commands(node, script)[name]
      const held = await run(file, command.get, home)
      if (name === 'gemini') {
        if (held.code !== 0) return false
        if (/(^|\s)luma:/m.test(held.out)) return true
      } else {
        if (held.code === 0) return true
        // Codex writes over an entry, so anything but a plain "there is none" stops here.
        if (name === 'codex' && !ABSENT.test(held.out)) return false
      }
      const added = await run(file, command.add, home)
      return added.code === 0 || /already exists/i.test(added.out)
    }
  }
}

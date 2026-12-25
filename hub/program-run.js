// The programs that an owner installed, run as the owner's own (Contract 5.19). createPrograms answers the
// port provider of Contract U. It imports no adapter and no find: a caller hands both in.
//
// Each program runs in a process group of its own, and 'stopped' is said only when that group is empty.
import {spawn as nodeSpawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtempSync, rmdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir, userInfo} from 'node:os'
import {dirname, extname, join} from 'node:path'
import {providerNames, withNamed} from './provider-catalogue.js'

const LINE_BYTES = 1_048_576
// A question of a program waits until the person answers or the run is stopped. This is the end of the year 9999.
const NEVER = 253402214400000
// After a stop was asked: first the program's own way, then SIGTERM, then SIGKILL.
const TERM_AFTER = 2000
const KILL_AFTER = 5000
// How long a program may stay once it has reported.
const LINGER = 5000
// How long the output of a program that exited is still read, where something else holds its pipe.
const DRAIN = 1000
const LOOK_EVERY = 50
// At most one progress is told in this time.
const PROGRESS_MS = 1000
// The words that come within this time are told as one piece, as each event is a stored row.
const DELTA_MS = 250

const said = {
  missing: 'The program could not be found, so nothing was started.',
  cannotAsk: 'This version cannot ask you, so it was not started in a mode that asks.',
  start: 'The program could not be started.',
  attach: 'An attached file could not be saved on this computer, so nothing was started.',
  noReport: 'The program ended without a report.',
  tooLong: 'The program wrote more than Luma reads.',
  noForm: 'The program did not answer in a form that Luma reads.'
}

// The environment of today's task launch (hub/agent-workers.js), and nothing more.
export function environment(file, home) {
  const env = {
    HOME: home,
    PATH: [
      dirname(file),
      join(home, '.local/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ].join(':'),
    LANG: 'en_US.UTF-8',
    NO_COLOR: '1'
  }
  // A program looks its own sign-in up by the account's name, and without it says it is signed out.
  const {username} = userInfo()
  Object.assign(env, {USER: username, LOGNAME: username})
  for (const key of ['TMPDIR', 'SHELL', 'LANG', 'LC_ALL', 'TZ'])
    if (process.env[key]) env[key] = process.env[key]
  return env
}

const isJson = text => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

// A plain base name that no other file of the run has, also where case does not tell two names apart.
function fileName(name, taken) {
  const plain = String(name)
    .split(/[/\\]/)
    .at(-1)
    .replace(/\p{Cc}/gu, '')
    .trim()
  const base = plain && plain !== '.' && plain !== '..' ? plain : 'file'
  const end = extname(base)
  let free = base
  for (let n = 2; taken.has(free.normalize().toLowerCase()); n++)
    free = base.slice(0, base.length - end.length) + ' (' + n + ')' + end
  taken.add(free.normalize().toLowerCase())
  return free
}

// launcher is {node, script, data}: Luma's own tools for a program in a run (hub/luma-mcp.js), with the folder of the
// hub. Without one no program is given them.
export function createPrograms({
  machine,
  catalogue,
  find,
  adapters,
  clock,
  home,
  spawn = nodeSpawn,
  sessions = null,
  launcher = null,
  temp = tmpdir()
}) {
  const known = new Map() // id -> what the last find said of asking
  const runs = new Set()
  let closed = false

  const adapterOf = id => (Object.hasOwn(adapters, id) ? adapters[id] : null)
  const routeOf = (id, model) =>
    withNamed(catalogue.routes(machine), {machine, provider: id, model}).find(
      route => route.provider === id && route.model === (model ?? 'undisclosed') && route.holds.includes('machine-run')
    )
  const asks = id => known.get(id) ?? null

  // What find says now, or null. Only the yes or no of asking is kept.
  async function look(id) {
    const adapter = adapterOf(id)
    if (!adapter) return null
    let found = null
    try {
      found = await find(id)
      if (found) known.set(id, adapter.asks(found.help) === true)
    } catch {
      found = null
    }
    if (!found) known.delete(id)
    return found
  }

  function start(launch, {emit, signal, capability = null}) {
    const stopping = new AbortController() // ends every wait of this run once it is over
    let child = null
    let talk = null
    let session = null
    let stopAsked = false
    let reported = false
    let ending = false
    let over = false
    let folder = null // the attached files of this run
    let held = null // the folder of the capability's file, while there is one
    let finish
    const finished = new Promise(resolve => {
      finish = resolve
    })
    const run = {stop, finished}
    runs.add(run)

    // While `quiet` runs, the newest progress is kept, and told when the second is over.
    let quiet = null
    let kept = null

    function dropProgress() {
      quiet?.abort()
      quiet = null
      kept = null
    }

    // The first piece of an answer is told at once. What follows within DELTA_MS is joined.
    let joining = null
    let joined = ''

    function flushDelta() {
      if (!joined) return
      const text = joined
      joined = ''
      send({type: 'delta', text})
    }

    function tellDelta(event) {
      if (joining) {
        joined += event.text
        return
      }
      send(event)
      pace()
    }

    function pace() {
      const beat = (joining = new AbortController())
      clock.sleep(DELTA_MS, beat.signal).then(() => {
        if (beat.signal.aborted) return
        joining = null
        if (!joined) return
        flushDelta()
        pace()
      })
    }

    function tellProgress(event) {
      if (quiet) {
        kept = event
        return
      }
      const second = (quiet = new AbortController())
      session?.say(event.text)
      send(event)
      clock.sleep(PROGRESS_MS, second.signal).then(() => {
        if (second.signal.aborted) return
        quiet = null
        const next = kept
        kept = null
        if (next) tellProgress(next)
      })
    }

    // A report, a question and the end come after what was kept would have, so what was kept is dropped.
    // A usage event leaves it and its second alone.
    function tell(event) {
      if (event.type !== 'usage') dropProgress()
      send(event)
    }

    // Words that wait go out before whatever follows them.
    function send(event) {
      if (event.type !== 'delta') flushDelta()
      try {
        Promise.resolve(emit(event)).catch(() => {})
      } catch {}
    }

    // The capability goes by a file that only the person can read, never by the environment or the arguments. The
    // launcher removes it once it has read it, and the end of the run removes what is left.
    function toolServer() {
      if (!capability || !launcher) return null
      held = mkdtempSync(join(temp, 'luma-run-'))
      const file = join(held, 'capability')
      writeFileSync(file, capability, {mode: 0o600, flag: 'wx'})
      return {
        // A person may have connected the same program to Luma under 'luma'.
        name: 'luma_run_' + randomBytes(4).toString('hex'),
        command: launcher.node,
        args: [launcher.script, '--run'],
        env: {LUMA_RUN_FILE: file, LUMA_HOME: launcher.data}
      }
    }

    function dropFile() {
      if (!held) return
      try {
        rmSync(join(held, 'capability'), {force: true})
        rmdirSync(held)
      } catch {}
      held = null
    }

    function done() {
      if (over) return
      over = true
      dropFile()
      dropProgress()
      joining?.abort()
      stopping.abort()
      signal?.removeEventListener('abort', stop)
      child?.stdin?.destroy()
      child?.stdout?.destroy()
      child?.stderr?.destroy()
      try {
        if (folder) rmSync(folder, {recursive: true, force: true})
      } catch {}
      runs.delete(run)
      finish()
    }

    function stopped() {
      tell({type: 'stopped'})
      session?.end('stopped')
    }

    const wait = ms => clock.sleep(ms, stopping.signal)

    function write(lines) {
      if (!child?.stdin?.writable) return
      for (const line of lines) child.stdin.write(line + '\n')
    }

    // False once nothing of the program's group is left. A group that is gone is never signalled again.
    let empty = false
    function group(name) {
      if (empty || !child?.pid) return false
      try {
        process.kill(-child.pid, name)
        return true
      } catch (error) {
        if (error.code === 'ESRCH') empty = true
        return !empty
      }
    }

    async function end() {
      if (ending || over) return
      ending = true
      await wait(TERM_AFTER)
      if (over) return
      group('SIGTERM')
      await wait(KILL_AFTER)
      if (over) return
      group('SIGKILL')
    }

    // The report comes once. Then the input is closed and the program has LINGER to go.
    function report(event) {
      if (reported || over) return
      reported = true
      tell(event)
      session?.end(event.outcome)
      child?.stdin?.end()
      wait(LINGER).then(() => {
        if (!over) end()
      })
    }
    const fail = text => report({type: 'report', text, outcome: 'failed', files: []})

    function stop() {
      if (stopAsked || over) return
      stopAsked = true
      // Before the spawn there is nothing to end.
      if (!child) {
        stopped()
        done()
        return
      }
      try {
        write(talk.stop())
      } catch {}
      end()
    }

    let bad = 0
    function take(bytes) {
      if (reported || over) return
      if (bytes.length > LINE_BYTES) return fail(said.tooLong)
      const text = bytes.toString('utf8').replace(/\r$/, '')
      if (!text.trim()) return
      if (!isJson(text)) {
        if (++bad === 3) fail(said.noForm)
        return
      }
      let answered
      try {
        answered = talk.line(text)
        write(answered.write)
      } catch {
        return fail(said.noForm)
      }
      for (const event of answered.events) {
        if (reported) return
        if (event.type === 'report') report(event)
        else if (event.type === 'prompt') tell({...event, expires: NEVER})
        else if (event.type === 'progress') tellProgress(event)
        else if (event.type === 'delta') tellDelta(event)
        else tell(event)
      }
      if (answered.done) child.stdin.end()
    }

    function read(stream) {
      let parts = []
      let size = 0
      stream.on('data', chunk => {
        if (reported) return
        let from = 0
        for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
          take(Buffer.concat([...parts, chunk.subarray(from, at)]))
          parts = []
          size = 0
          from = at + 1
        }
        parts.push(chunk.subarray(from))
        size += chunk.length - from
        if (size > LINE_BYTES) {
          parts = []
          size = 0
          fail(said.tooLong)
        }
      })
      stream.on('end', () => {
        if (size) take(Buffer.concat(parts))
      })
    }

    async function exited(drained) {
      await Promise.race([drained, wait(DRAIN)])
      if (over) return
      if (!stopAsked) fail(said.noReport)
      while (!over && group(0)) await wait(LOOK_EVERY)
      if (over) return
      if (stopAsked && !reported) stopped()
      done()
    }

    // Each binary input is written for the program to read, and named by its path in place of its text.
    function attached() {
      const taken = new Set()
      return launch.inputs.map(input => {
        if (typeof input.data !== 'string') return input
        folder ??= mkdtempSync(join(temp, 'luma-run-'))
        const saved = join(folder, fileName(input.name, taken))
        writeFileSync(saved, Buffer.from(input.data, 'base64'), {flag: 'wx', mode: 0o600})
        return {...input, saved}
      })
    }

    async function begin() {
      const found = await look(launch.provider)
      if (over) return
      const adapter = adapterOf(launch.provider)
      const cannot = !found
        ? said.missing
        : adapter.asking.includes(launch.mode) && !asks(launch.provider)
          ? said.cannotAsk
          : null
      if (cannot) {
        fail(cannot)
        return done()
      }
      let inputs
      try {
        inputs = attached()
      } catch {
        fail(said.attach)
        return done()
      }
      try {
        const mcp = toolServer()
        talk = adapter.open({launch: {...launch, inputs}, help: found.help, home, folder, mcp})
        session =
          sessions?.begin({
            operation: launch.operation,
            run: launch.run,
            step: launch.step,
            account: launch.requester.account,
            workspace: launch.workspace,
            kind: 'program',
            target: {machine, title: providerNames[launch.provider].label, place: null, profile: null},
            count: 1,
            asks: asks(launch.provider),
            hooks: {takeover: null, handback: null, frame: null, input: null, private: null, allowed: null}
          }) ?? null
        child = spawn(found.file, [...(found.script ? [found.script] : []), ...talk.args], {
          cwd: home,
          env: found.env ?? environment(found.file, home),
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: true
        })
      } catch {
        fail(said.start)
        return done()
      }
      if (!child.pid) {
        child.on('error', () => {})
        fail(said.start)
        return done()
      }
      child.on('error', () => {})
      // A program that closed its input takes no more lines.
      child.stdin.on('error', () => {})
      // The error output is read so that the program never waits for it, and nothing of it is kept.
      child.stderr.resume()
      const drained = new Promise(resolve => child.stdout.once('close', resolve))
      read(child.stdout)
      child.once('exit', () => exited(drained))
      write(talk.first)
      // A program that cannot ask runs one way: it reads its input to the end before it starts.
      if (adapter.asks(found.help) !== true) child.stdin.end()
    }

    function answer(prompt) {
      if (!talk || over) return
      try {
        write(talk.answer(prompt))
      } catch {}
    }

    if (signal?.aborted || closed) stop()
    else {
      signal?.addEventListener('abort', stop, {once: true})
      begin().catch(() => {
        fail(said.start)
        done()
      })
    }
    return {stop, answer, over: finished}
  }

  return {
    consented: id => catalogue.consented(machine, id),
    installed: id => (adapterOf(id) ? catalogue.installed(machine, id) : {ok: false, reason: null}),
    revision: (id, model) => routeOf(id, model)?.revision ?? null,
    // A version that cannot ask offers no mode in which the program would stop for a person.
    modes: (id, model) =>
      (routeOf(id, model)?.permissions ?? []).filter(
        mode => !(asks(id) === false && adapterOf(id)?.asking.includes(mode))
      ),
    asks,
    learn: async id => {
      await look(id)
    },
    start,
    async close() {
      closed = true
      const open = [...runs]
      for (const run of open) run.stop()
      await Promise.all(open.map(run => run.finished))
    }
  }
}

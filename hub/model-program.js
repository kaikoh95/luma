// The owner's own programs under the model port (Contract 5.9, PROGRAMS). A call
// runs under the owner's profile and sign-in, with the program's own flags
// keeping its tools, hooks, plugins, memory and MCP servers off. No sandbox.
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir, userInfo} from 'node:os'
import {basename, join} from 'node:path'
import {claudeRequirement, locate, run, textFlags} from './agent-cli.js'
import {
  codexOptions,
  geminiArguments,
  geminiPolicy,
  imageTransport,
  installation,
  workerSupportsImages
} from './agent-workers.js'
import {cliFlags, cliOptions} from './cli-preferences.js'
import {claudeCodeReport, desktopJPEG} from './providers.js'

const deadline = 120000,
  maxInput = 128 * 1024,
  maxOutput = 2 * 1024 * 1024
const cannotHold = "This version can't keep its own tools off"
const unreadable = 'This program could not be checked'
const vendor = {codex: 'codex', claude: 'claude', 'gemini-cli': 'gemini'}
const closed = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'use'],
  properties: {
    text: {type: 'string'},
    use: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'input'],
        properties: {name: {type: 'string'}, input: {type: 'string'}}
      }
    }
  }
}
const flagsOf = list => list.filter(arg => arg.startsWith('--'))
const required = {
  claude: [
    ...flagsOf(textFlags).filter(flag => flag !== '--max-turns'),
    '--system-prompt',
    '--verbose',
    '--json-schema'
  ],
  // --config is the long name of the -c that codex is given.
  codex: [...flagsOf(codexOptions), '--sandbox', '--output-schema', '--config'],
  'gemini-cli': [...flagsOf(geminiArguments), '--approval-mode']
}

export async function findProgram(name) {
  try {
    if (name === 'claude') {
      if (!['darwin', 'linux'].includes(process.platform)) return null
      const entry = await locate('claude')
      return entry?.file
        ? {
            file: entry.file,
            stamp: entry.stamp,
            home: entry.home,
            note: entry.note,
            signature: claudeRequirement,
            script: null
          }
        : null
    }
    if (!Object.hasOwn(vendor, name)) return null
    const entry = await installation(vendor[name])
    // The real home, so that the sign-in counts. The old planner's separate
    // Gemini profile is not used.
    return entry
      ? {
          file: entry.file,
          stamp: entry.stamp,
          home: entry.taskHome || entry.home,
          note: entry.note ?? null,
          signature: entry.signature ?? null,
          script: entry.script ?? null
        }
      : null
  } catch {
    return null
  }
}

// may is false before the person's yes: a program whose file or signature gives a note is then not started at all, and
// held says that its help was not read.
export async function probeProgram(entry, {start = spawn, platform = process.platform, may = true} = {}) {
  let signed = true
  if (platform === 'darwin' && entry.signature) {
    const check = await run(start, '/usr/bin/codesign', ['--verify', '--strict', '-R', entry.signature, entry.file], {
      timeout: 6000
    })
    signed = check.code === 0
  }
  if (!may && (entry.note || !signed)) return {help: '', signed, held: true}
  const args = entry.script
    ? [entry.script, '--help']
    : basename(entry.file) === 'codex'
      ? ['exec', '--help']
      : ['--help']
  const result = await run(start, entry.file, args, {timeout: 10000})
  return {help: result.code === 0 ? result.output : '', signed}
}

const count = n => (Number.isSafeInteger(n) && n >= 0 && n < 1e9 ? n : 'unknown')
const usageOf = (input, cacheRead, cacheWrite, output, reasoning) => {
  const usage = {
    input: count(input),
    cacheRead: count(cacheRead),
    cacheWrite: count(cacheWrite),
    output: count(output),
    reasoning: count(reasoning),
    source: 'provider'
  }
  return Object.values(usage).some(Number.isSafeInteger) ? usage : null
}
function claudeUsage(event) {
  const u = event.usage,
    report = claudeCodeReport(event).usage
  const usage = usageOf(report?.input, u?.cache_read_input_tokens, u?.cache_creation_input_tokens, report?.output)
  const cost = event.total_cost_usd
  if (!Number.isFinite(cost) || cost < 0 || cost > 1e6) return usage
  const amount = cost > 0 ? Math.max(1, Math.round(cost * 1e6)) : 0
  return {
    ...(usage || {
      input: 'unknown',
      cacheRead: 'unknown',
      cacheWrite: 'unknown',
      output: 'unknown',
      reasoning: 'unknown',
      source: 'provider'
    }),
    cost: {currency: 'USD', amount}
  }
}
const failureCode = text => {
  if (typeof text !== 'string') return
  if (
    /not (?:logged|signed) in|login required|authentication required|unauthenticated|please (?:log|sign) in|\/login|unauthorized|\b40[13]\b/i.test(
      text
    )
  )
    return 'signed_out'
  if (/rate limit|usage limit|quota exceeded|resource_exhausted|too many requests/i.test(text)) return 'limited'
}
const foreign = /tool|hook|mcp|approval|permission|command|exec|control/i

// One reader for each program. line() answers true where the program did
// something of its own, and keeps the answer, the usage and the end mark.
function reader(name, schema) {
  const state = {text: '', usage: null, done: false, failure: null}
  const fail = (code, text) => {
    state.failure = failureCode(text) || code
  }
  const lines = {
    claude(event) {
      // The structured answer is the program's own output form and no tool.
      const own = part => part?.type?.endsWith('tool_use') && !(schema && part.name === 'StructuredOutput')
      if (event.type === 'system') {
        if (event.subtype !== 'init') return foreign.test(event.subtype)
        return !!event.mcp_servers?.length || !!event.tools?.some(tool => !(schema && tool === 'StructuredOutput'))
      }
      if (event.type === 'assistant') return !!event.parent_tool_use_id || !!event.message?.content?.some(own)
      if (event.type === 'user') return !schema && !!event.message?.content?.some(part => part.type === 'tool_result')
      if (event.type !== 'result') return foreign.test(event.type)
      if (event.permission_denials?.length || Object.values(event.usage?.server_tool_use || {}).some(Boolean))
        return true
      state.done = true
      state.usage = claudeUsage(event)
      state.text = schema && event.structured_output ? JSON.stringify(event.structured_output) : event.result
      if (event.stop_reason === 'max_tokens') fail('too_long')
      else if (event.subtype !== 'success' || event.is_error !== false) fail('invalid_answer', event.result)
    },
    codex(event) {
      if (event.type?.startsWith('item.')) {
        const type = event.item?.type
        if (type === 'agent_message') {
          if (event.type === 'item.completed') state.text = event.item.text
        } else return !['reasoning', 'error'].includes(type)
      } else if (event.type === 'turn.completed' || event.type === 'turn.failed') {
        const u = event.usage
        state.done = true
        state.usage = u
          ? usageOf(
              u.input_tokens,
              u.cached_input_tokens,
              u.cache_write_input_tokens,
              u.output_tokens,
              u.reasoning_output_tokens
            )
          : null
        if (event.type === 'turn.failed') fail('unavailable', event.error?.message)
      } else if (event.type === 'error') {
        const detail = event.error?.message ?? event.message
        if (!/^Reconnecting\.\.\./.test(detail)) fail('unavailable', detail)
      } else return foreign.test(event.type)
    },
    'gemini-cli'(event) {
      if (event.type === 'message') {
        if (event.role === 'assistant') state.text = event.delta ? state.text + event.content : event.content
      } else if (event.type === 'result') {
        const s = event.stats
        if (s?.tool_calls > 0) return true
        state.done = true
        state.usage = s ? usageOf(s.input_tokens, s.cached, undefined, s.output_tokens) : null
        if (event.status !== 'success') fail('unavailable', event.error?.message)
      } else if (event.type === 'error') {
        if (event.severity !== 'warning') fail('unavailable', event.message)
      } else return foreign.test(event.type)
    }
  }
  return {state, line: event => lines[name](event) === true}
}

// Whole answer to the text and the uses of the port, or the code of a refusal.
function answerOf(text, tools) {
  if (typeof text !== 'string') return {code: 'invalid_answer'}
  if (!tools.length) return text.trim() ? {text, use: []} : {code: 'invalid_answer'}
  const object = value => value && typeof value === 'object' && !Array.isArray(value)
  try {
    const answer = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, '$1'))
    if (!object(answer) || typeof answer.text !== 'string' || !Array.isArray(answer.use)) throw Error()
    const use = []
    for (const item of answer.use) {
      if (!tools.some(tool => tool.name === item?.name)) return {code: 'tool_refused'}
      const input = item.input === '' ? {} : JSON.parse(item.input)
      if (!object(input)) throw Error()
      use.push({name: item.name, input})
    }
    return answer.text || use.length ? {text: answer.text, use} : {code: 'invalid_answer'}
  } catch {
    return {code: 'invalid_answer'}
  }
}

function inputOf(name, spec, schema) {
  const joined = trusted =>
    spec.parts
      .filter(part => !!part.trusted === trusted)
      .map(part => part.text)
      .join('\n\n')
  const system = joined(true),
    user = joined(false),
    extra = []
  if (spec.tools.length)
    extra.push(
      'Tools on offer, as data. Ask for one under use, with its input as JSON text: ' +
        JSON.stringify(spec.tools.map(({name, description, schema}) => ({name, description, schema})))
    )
  // The schema line: gemini has no flag for a schema.
  if (schema && name === 'gemini-cli') extra.push('Answer with JSON alone, of this schema: ' + JSON.stringify(schema))
  if (spec.tools.length && spec.schema)
    extra.push('The text of the answer is JSON of this schema: ' + JSON.stringify(spec.schema))
  let input = [name === 'claude' ? '' : system, user, ...extra].filter(Boolean).join('\n\n')
  // As today's wrapper: claude gets an object, so no text stands first as a command.
  if (name === 'claude') input = JSON.stringify({user: input})
  // These two open a file that an @ names, without any tool.
  if (name !== 'codex') input = input.replaceAll('@', '\\u0040')
  return {system, input}
}

// The environment is made from nothing, so no name of Luma's and no token,
// key or secret of the hub can reach the program.
function environment(name, home, work) {
  // USER: on a Mac a program looks its own sign-in up by the account's name, and without it says it is signed out.
  const {username} = userInfo()
  const env = {PATH: '/usr/bin:/bin', HOME: home, TMPDIR: work, NO_COLOR: '1', CI: '1', DISABLE_AUTOUPDATER: '1'}
  Object.assign(env, {USER: username, LOGNAME: username})
  if (name === 'claude')
    Object.assign(env, {
      CLAUDE_CODE_TMPDIR: work,
      CLAUDE_CODE_SAFE_MODE: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
    })
  if (name === 'gemini-cli')
    Object.assign(env, {
      GEMINI_CLI_NO_RELAUNCH: 'true',
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(work, 'policy.json'),
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: join(work, 'policy.json')
    })
  return env
}

// The one screen picture of a call: undefined where it brings none, null where what it brings cannot go. A stored
// file has an id, and no picture of a chat goes to a program.
function pictureOf(parts) {
  const [part, more] = parts.filter(each => each.file || each.data !== undefined)
  if (!part) return
  if (more || part.file?.id !== undefined || part.file?.type !== 'image/jpeg') return null
  return desktopJPEG('data:image/jpeg;base64,' + part.data) ?? null
}

async function commandOf(name, entry, work, selection, schema, system, image) {
  if (name === 'claude') {
    const flags = [...textFlags]
    // Every line has to be read as it comes, so that a use of a tool ends the run.
    flags[flags.indexOf('--output-format') + 1] = 'stream-json'
    // A picture goes over stdin alone, in a message of the stream.
    if (image) flags[flags.indexOf('--input-format') + 1] = 'stream-json'
    return [
      ...flags,
      '--verbose',
      ...selection,
      '--system-prompt',
      system,
      ...(schema ? ['--json-schema', JSON.stringify(schema)] : [])
    ]
  }
  if (name === 'codex') {
    const file = join(work, 'schema.json')
    if (schema) await writeFile(file, JSON.stringify(schema), {flag: 'wx', mode: 0o400})
    // In the folder of this run, which goes with it. A flag follows, so that --image takes this name alone.
    if (image) await writeFile(join(work, 'desktop.jpg'), image, {flag: 'wx', mode: 0o400})
    return [
      ...codexOptions,
      ...(image ? ['--image', 'desktop.jpg'] : []),
      '--sandbox',
      'read-only',
      '-c',
      'mcp_servers={}',
      ...selection,
      ...(schema ? ['--output-schema', file] : []),
      '-'
    ]
  }
  await writeFile(
    join(work, 'policy.json'),
    JSON.stringify({...geminiPolicy, tools: {...geminiPolicy.tools, core: []}}),
    {flag: 'wx', mode: 0o400}
  )
  const flags = [...geminiArguments]
  flags[flags.indexOf('--output-format') + 1] = 'stream-json'
  return [entry.script, '--approval-mode', 'default', ...selection, ...flags]
}

export function createProgram(
  name,
  {find = findProgram, start = spawn, platform = process.platform, probe = probeProgram, allowed = () => false} = {}
) {
  let cache
  const none = extra => ({
    found: false,
    ready: 'no',
    holds: false,
    reason: null,
    models: [],
    efforts: [],
    byModel: {},
    modes: [],
    images: false,
    bridge: false,
    revision: '',
    server: {one: false, off: false},
    ...extra
  })
  async function inspect() {
    const supported = name === 'claude' ? ['darwin', 'linux'] : ['darwin']
    const entry = supported.includes(platform) ? await find(name) : null
    if (!entry) return {state: none()}
    const key = JSON.stringify([entry.file, entry.stamp, entry.script, entry.home])
    const may = allowed()
    if (cache?.key !== key || (cache.held && may)) {
      let probed
      try {
        probed = await probe(entry, {may})
      } catch {
        return {state: none({found: true, reason: unreadable})}
      }
      cache = {key, ...probed}
    }
    const {help} = cache,
      listed = new Set(help.match(/--[a-zA-Z-]+/g))
    const holds = required[name].every(flag => listed.has(flag))
    const options = cache.held ? null : await cliOptions(vendor[name], help, entry.home)
    const server =
      name === 'claude'
        ? {one: listed.has('--mcp-config'), off: listed.has('--strict-mcp-config')}
        : name === 'codex'
          ? {one: listed.has('--config'), off: listed.has('--config')}
          : {one: false, off: listed.has('--allowed-mcp-server-names')}
    // ready stays unknown: only a call shows whether the sign-in still counts.
    return {
      entry,
      options,
      state: {
        found: true,
        ready: 'unknown',
        holds,
        reason: holds || cache.held ? null : cannotHold,
        note: entry.note ?? (cache.signed === false ? 'unsigned' : null),
        models: options?.models ?? [],
        efforts: options?.efforts ?? [],
        byModel: options?.byModel ?? {},
        modes: (options?.permissionModes ?? []).map(({id, label}) => ({id, label})),
        // Whether a run of it can be given Luma's tools: by its help, or for gemini by its protocol.
        bridge:
          name === 'claude'
            ? listed.has('--mcp-config')
            : name === 'codex'
              ? listed.has('--config')
              : listed.has('--acp') || listed.has('--experimental-acp'),
        images: workerSupportsImages('worker:' + vendor[name], {desktopImages: imageTransport(vendor[name], help)}),
        revision: createHash('sha256')
          .update(JSON.stringify([entry.stamp, help]))
          .digest('hex')
          .slice(0, 24),
        server
      }
    }
  }
  async function state() {
    try {
      return (await inspect()).state
    } catch {
      return none({reason: unreadable})
    }
  }

  async function* ask(spec, {signal} = {}) {
    const refused = code => ({type: 'refused', code, retryAfter: null})
    if (signal?.aborted) return
    if (spec.purpose !== 'reasoning-only') {
      yield refused('unsupported')
      return
    }
    let entry, options, selection
    const image = pictureOf(spec.parts)
    try {
      const found = await inspect()
      if (!found.state.holds || image === null || (image && !found.state.images)) {
        yield refused('unsupported')
        return
      }
      ;({entry, options} = found)
      const model = spec.route.model === 'undisclosed' ? '' : (spec.route.model ?? ''),
        effort = spec.route.effort ?? ''
      selection = model || effort ? cliFlags(vendor[name], options, {model, effort}) : []
    } catch {
      yield refused('unsupported')
      return
    }
    const schema = spec.tools.length ? closed : (spec.schema ?? null)
    const {system, input} = inputOf(name, spec, schema)
    if (Buffer.byteLength(input) + Buffer.byteLength(system) > maxInput) {
      yield refused('too_large')
      return
    }

    const read = reader(name, schema),
      over = new AbortController()
    let work,
      timer,
      late = false,
      own = false,
      garbled = false,
      heard = false,
      code = null
    try {
      work = await mkdtemp(join(tmpdir(), 'luma-program-'))
      const args = await commandOf(name, entry, work, selection, schema, system, image)
      const sent =
        image && name === 'claude'
          ? JSON.stringify({
              type: 'user',
              message: {
                role: 'user',
                content: [
                  {type: 'text', text: input},
                  {type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: image.toString('base64')}}
                ]
              }
            }) + '\n'
          : input
      const decoder = new TextDecoder('utf-8', {fatal: true})
      let tail = '',
        size = 0
      const take = line => {
        if (!line.trim()) return
        let event
        try {
          event = JSON.parse(line)
        } catch {
          garbled = true
          throw Error('invalid_answer')
        }
        heard = true
        if (read.line(event)) {
          own = true
          throw Error('tool_refused')
        }
      }
      // run of hub/agent-cli.js starts the group, reads it and ends it by ID.
      const task = {
        cwd: work,
        env: environment(name, entry.home, work),
        start: stdin => {
          timer = setTimeout(() => {
            late = true
            over.abort()
          }, deadline)
          stdin.end(sent)
        },
        write: chunk => {
          size += chunk.length
          if (size > maxOutput) {
            garbled = true
            throw Error('invalid_answer')
          }
          let decoded
          try {
            decoded = decoder.decode(chunk, {stream: true})
          } catch (error) {
            garbled = true
            throw error
          }
          const lines = (tail + decoded).split('\n')
          tail = lines.pop()
          lines.forEach(take)
        }
      }
      await run(start, entry.file, args, {
        signal: signal ? AbortSignal.any([signal, over.signal]) : over.signal,
        task,
        parseResult: result => {
          if (!result.stopped) {
            code = result.code
            try {
              take(tail)
            } catch {}
          }
          return result
        }
      })
    } catch {
      /* What the reader saw decides below. No word of an error leaves. */
    } finally {
      clearTimeout(timer)
      if (work) await rm(work, {recursive: true, force: true, maxRetries: 2}).catch(() => {})
    }
    if (signal?.aborted) return
    const {usage, done, failure, text} = read.state
    if (late) {
      yield {type: 'lost'}
      return
    }
    const spent = usage ? [{type: 'usage', ...usage}] : []
    if (own || garbled || failure || !done || code !== 0) yield* spent
    if (own) {
      yield refused('tool_refused')
      return
    }
    if (garbled) {
      yield refused('invalid_answer')
      return
    }
    if (failure) {
      yield refused(failure)
      return
    }
    if (!done || code !== 0) {
      // Nothing heard: no connection. A stream with no end mark: lost.
      if (!heard) yield refused('unavailable')
      else yield {type: 'lost'}
      return
    }
    const answer = answerOf(text, spec.tools)
    if (answer.code) {
      yield* spent
      yield refused(answer.code)
      return
    }
    if (answer.text) yield {type: 'delta', text: answer.text}
    yield* spent
    yield {type: 'reply', text: answer.text, use: answer.use}
  }
  return {ask, state}
}

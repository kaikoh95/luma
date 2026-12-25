// @ts-check
// The ADAPTER of a program that speaks the Agent Client Protocol (JSON-RPC over stdio), for the tools of
// hub/ai-tools.json, the ones a person added and Gemini CLI (hub/program-gemini.js). Luma offers the program no
// files and no terminal of its own.
import {
  chosen,
  deltas,
  modeSaid,
  named,
  NOT_TAKEN,
  OWN_MODE,
  parsed,
  progress,
  prompts,
  reportEvent,
  texts,
  unknownRequest,
  usageEvent,
  word
} from './program-codex.js'

const SIGN_IN = 'The program asks you to sign in. Sign in to it on that computer, then ask again.'
const AUTH_REQUIRED = -32000
const toolKinds = {
  execute: 'command',
  edit: 'files',
  delete: 'files',
  move: 'files',
  read: 'read',
  search: 'read',
  fetch: 'web'
}
// How the program may spell a mode that the flag names.
const spellings = {auto_edit: ['auto_edit', 'autoEdit']}
const count = n => Number.isSafeInteger(n) && n >= 0

export const initialize = id =>
  JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: 1,
      clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false},
      clientInfo: {name: 'luma', version: '1'}
    }
  })

// Output includes the thoughts once.
function usageOf(result) {
  const u = result?.usage
  const quota = result?._meta?.quota?.token_count
  const input = u?.inputTokens ?? quota?.input_tokens
  let output = u?.outputTokens ?? quota?.output_tokens
  if (count(u?.thoughtTokens) && u.totalTokens === input + output + u.thoughtTokens) output += u.thoughtTokens
  return usageEvent({input, output, cached: u?.cachedReadTokens})
}

// The files or the words of what is asked, whole.
function words(call) {
  const kind = toolKinds[call?.kind]
  if (kind === 'files') {
    const paths = [...(call.locations ?? []), ...(call.content ?? []).filter(part => part.type === 'diff')]
      .map(part => part.path)
      .filter(path => typeof path === 'string')
    if (paths.length) return ['files', [...new Set(paths)].join('\n')]
  }
  if (typeof call?.title !== 'string' || !call.title) return null
  return [kind === 'command' ? 'command' : 'tool', call.title]
}

/**
 * mcp is Luma's own tools for this run, {name, command, args, env}, or null. Each run has a session of its own.
 * @param {any} launch
 * @param {string[]} args
 * @param {string} home the folder of the run
 * @param {{name: string, command: string, args: string[], env?: Record<string, string>}|null} [mcp]
 * @param {{flagged?: boolean}} [given] flagged: the arguments already name the model
 */
export function agentProtocol(launch, args, home, mcp = null, {flagged = false} = {}) {
  const waiting = prompts()
  const pieces = deltas()
  // What the program told of each of its tool calls: a question for leave may name one by its ID alone.
  const calls = new Map()
  const sent = new Map() // request ID -> what it was for
  let session = null
  let answer = ''
  let stopped = false
  let done = false
  let lowered = false
  let id = 0
  const send = body => JSON.stringify({jsonrpc: '2.0', ...body})
  const request = (kind, method, params) => {
    sent.set(++id, kind)
    return send({id, method, params})
  }
  const selected = (to, optionId) =>
    send({id: to, result: {outcome: optionId ? {outcome: 'selected', optionId} : {outcome: 'cancelled'}}})
  // The protocol takes the variables of a server as a list of name and value.
  const servers = mcp ? [{...mcp, env: Object.entries(mcp.env ?? {}).map(([name, value]) => ({name, value}))}] : []

  sent.set(++id, 'initialize')
  const first = initialize(id)

  function ask(write) {
    const prompt = texts(launch).map(text => ({type: 'text', text}))
    write.push(request('prompt', 'session/prompt', {sessionId: session, prompt}))
  }

  function opened(result, events, write) {
    const said = word(result?.modes?.currentModeId)
    // A chosen mode that the program says it does not run in stops the run before the goal.
    const mode = chosen(launch)
    if (mode && said && !(spellings[mode] ?? [mode]).includes(said)) {
      // Full that was not taken only asks more, so the goal goes on in the program's own mode.
      if (mode !== 'yolo') {
        events.push(reportEvent(NOT_TAKEN, true))
        done = true
        return
      }
      lowered = true
    }
    if (said) events.push(modeSaid('it runs in the mode ' + said))
    // A tool that takes its model by no flag is told it here. A newer one has a setting for it.
    const model = named(launch.model)
    if (!model || flagged) return ask(write)
    const setting = result?.configOptions?.find(option => option.category === 'model')
    write.push(
      setting
        ? request('model', 'session/set_config_option', {sessionId: session, configId: setting.id, value: model})
        : request('model', 'session/set_model', {sessionId: session, modelId: model})
    )
  }

  function response(got, events, write) {
    const kind = sent.get(got.id)
    if (!kind) return
    sent.delete(got.id)
    if (got.error) {
      events.push(usageEvent())
      // The tool's own words say what it did not take, such as a model that it does not know.
      const why = answer || got.error.message
      if (!stopped) events.push(reportEvent(got.error.code === AUTH_REQUIRED ? SIGN_IN : why, true))
      done = true
    } else if (stopped && kind !== 'prompt') {
      // Nothing more is sent once a stop was asked: no session and no goal.
      done = true
    } else if (kind === 'initialize') {
      write.push(request('new', 'session/new', {cwd: home, mcpServers: servers}))
    } else if (kind === 'new') {
      session = got.result?.sessionId
      opened(got.result, events, write)
    } else if (kind === 'model') {
      ask(write)
    } else {
      done = true
      waiting.all()
      const reason = got.result?.stopReason
      events.push(usageOf(got.result))
      // Where a stop was asked, only a finished turn gives a report: the runner says 'stopped'.
      const failed = reason !== 'end_turn'
      if (!(stopped && failed)) events.push(reportEvent(lowered ? OWN_MODE + '\n\n' + answer : answer, failed))
    }
  }

  function permission(got, events, write) {
    const options = got.params?.options
    const of = kind => (Array.isArray(options) ? options.filter(option => option.kind === kind) : [])
    const always = of('allow_always')
    const yes = [...of('allow_once'), ...always]
    const no = of('reject_once')[0]?.optionId ?? null
    const call = got.params?.toolCall
    const said =
      got.method === 'session/request_permission' && yes.length && words({...calls.get(call?.toolCallId), ...call})
    if (said) {
      // A lasting yes is never given to a plain approval: the person picks it by its name.
      const choices =
        yes.length > 1 || always.length ? yes.map(option => ({id: option.optionId, label: option.name})) : []
      events.push(
        waiting.add(
          said[0],
          said[1],
          {id: got.id, yes: yes.map(option => option.optionId), no, choices: choices.length > 0},
          choices
        )
      )
      return
    }
    events.push(unknownRequest())
    write.push(
      got.method === 'session/request_permission'
        ? selected(got.id, no)
        : send({id: got.id, error: {code: -32601, message: 'Not supported'}})
    )
  }

  function update(change, events) {
    if (change?.toolCallId) calls.set(change.toolCallId, {...calls.get(change.toolCallId), ...change})
    if (change?.sessionUpdate === 'agent_message_chunk') {
      const text = change.content?.text
      if (typeof text === 'string' && !text.startsWith('[MODE_UPDATE]')) {
        answer += text
        events.push(...pieces.of(text))
      }
    } else if (change?.sessionUpdate === 'tool_call') {
      // What it said before a tool is not the last answer.
      answer = ''
      pieces.pause()
      events.push(progress(toolKinds[change.kind]))
    }
  }

  return {
    args,
    first: [first],
    line(text) {
      const got = parsed(text)
      const events = []
      const write = []
      if (!done) {
        if (!got.method) response(got, events, write)
        else if (got.id != null) permission(got, events, write)
        else if (got.method === 'session/update') update(got.params?.update, events)
      }
      return {events, write, done}
    },
    answer({prompt, decision, choice, expired}) {
      const held = waiting.take(prompt)
      if (!held) return []
      const picked = expired
        ? null
        : decision === 'approve' && !held.choices
          ? held.yes[0]
          : decision === 'choose' && held.yes.includes(choice)
            ? choice
            : null
      return [selected(held.id, picked ?? held.no)]
    },
    stop() {
      stopped = true
      if (!session || done) return []
      // The protocol wants every open question answered as cancelled.
      return [
        send({method: 'session/cancel', params: {sessionId: session}}),
        ...waiting.all().map(held => selected(held.id, null))
      ]
    }
  }
}

/** The adapter of one tool: the same shape as hub/program-gemini.js. */
export function acp({id, args}) {
  return {
    id,
    asking: [],
    asks: () => true,
    open: ({launch, home, mcp = null}) => agentProtocol(launch, args, home, mcp)
  }
}

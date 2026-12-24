// @ts-check
// The ADAPTER of gemini-cli (Contract 5.19): its agent protocol (ACP, JSON-RPC over stdio). Where the help lists
// no flag for it, the program runs one way, as today. The runner puts the program's script before these arguments.
import {
  chosen,
  deltas,
  named,
  NOT_TAKEN,
  parsed,
  progress,
  prompts,
  modeSaid,
  reportEvent,
  textLines,
  texts,
  unknownRequest,
  usageEvent,
  word
} from './program-codex.js'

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
const flag = help =>
  /--acp(?![\w-])/.test(help) ? '--acp' : /--experimental-acp(?![\w-])/.test(help) ? '--experimental-acp' : null

const argsFor = (launch, first) => {
  const model = named(launch.model)
  const mode = chosen(launch)
  return [...first, ...(model ? ['--model', model] : []), ...(mode ? ['--approval-mode', mode] : [])]
}

// stream-json: the goal on the input, which the runner then ends.
function oneWay(launch) {
  let answer = ''
  let stopped = false
  return {
    args: argsFor(launch, ['--output-format', 'stream-json']),
    first: textLines(launch),
    line(text) {
      const got = parsed(text)
      const events = []
      let done = false
      if (got.type === 'message' && got.role === 'assistant' && typeof got.content === 'string')
        answer = got.delta ? answer + got.content : got.content
      else if (got.type === 'tool_use') {
        answer = ''
        events.push(progress(got.tool_name === 'run_shell_command' ? 'command' : 'tool'))
      } else if (got.type === 'result') {
        const s = got.stats
        events.push(usageEvent({input: s?.input_tokens, output: s?.output_tokens, cached: s?.cached}))
        const failed = got.status !== 'success'
        if (!(stopped && failed)) events.push(reportEvent(answer, failed))
        done = true
      }
      return {events, write: [], done}
    },
    answer: () => [],
    stop() {
      stopped = true
      return []
    }
  }
}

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

function agentProtocol(launch, args, home) {
  const waiting = prompts()
  const pieces = deltas()
  let session = null
  let answer = ''
  let stopped = false
  let done = false
  let id = 0
  const send = body => JSON.stringify({jsonrpc: '2.0', ...body})
  const request = (method, params) => send({id: ++id, method, params})
  const selected = (to, optionId) =>
    send({id: to, result: {outcome: optionId ? {outcome: 'selected', optionId} : {outcome: 'cancelled'}}})

  const initialize = request('initialize', {
    protocolVersion: 1,
    clientCapabilities: {fs: {readTextFile: false, writeTextFile: false}, terminal: false},
    clientInfo: {name: 'luma', version: '1'}
  })

  function response(got, events, write) {
    if (got.id > 3) return
    if (got.error) {
      events.push(usageEvent())
      if (!stopped) events.push(reportEvent(answer, true))
      done = true
    } else if (stopped && got.id < 3) {
      // Nothing more is sent once a stop was asked: no session and no goal.
      done = true
    } else if (got.id === 1) {
      write.push(request('session/new', {cwd: home, mcpServers: []}))
    } else if (got.id === 2) {
      session = got.result?.sessionId
      const said = word(got.result?.modes?.currentModeId)
      // A chosen mode that the program says it does not run in stops the run before the goal.
      const mode = chosen(launch)
      if (mode && said && !(spellings[mode] ?? [mode]).includes(said)) {
        events.push(reportEvent(NOT_TAKEN, true))
        done = true
        return
      }
      if (said) events.push(modeSaid('it runs in the mode ' + said))
      write.push(
        request('session/prompt', {sessionId: session, prompt: texts(launch).map(text => ({type: 'text', text}))})
      )
    } else if (got.id === 3) {
      done = true
      waiting.all()
      const reason = got.result?.stopReason
      events.push(usageOf(got.result))
      // Where a stop was asked, only a finished turn gives a report: the runner says 'stopped'.
      const failed = reason !== 'end_turn'
      if (!(stopped && failed)) events.push(reportEvent(answer, failed))
    }
  }

  function permission(got, events, write) {
    const options = got.params?.options
    const of = kind => (Array.isArray(options) ? options.filter(option => option.kind === kind) : [])
    const once = of('allow_once')
    const always = of('allow_always')
    const yes = [...once, ...always]
    const no = of('reject_once')[0]?.optionId ?? null
    const said = got.method === 'session/request_permission' && yes.length && words(got.params.toolCall)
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
    first: [initialize],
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

export const gemini = {
  id: 'gemini-cli',
  asking: ['auto_edit', 'plan'],
  asks: help => flag(help) !== null,
  open({launch, help, home, folder}) {
    // The folder of the attached files is outside the folder that the program works in.
    const also = folder && /--include-directories(?![\w-])/.test(help) ? ['--include-directories', folder] : []
    const acp = flag(help)
    const talk = acp ? agentProtocol(launch, argsFor(launch, [acp]), home) : oneWay(launch)
    return {...talk, args: [...talk.args, ...also]}
  }
}

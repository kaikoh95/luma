// @ts-check
// The ADAPTER of claude (Contract 5.19): print mode with stream-json. Where the program can ask, its questions
// come over the same stream as control requests. Else it runs one way, as today.
import {
  chosen,
  deltas,
  named,
  parsed,
  progress,
  prompts,
  modeSaid,
  OWN_MODE,
  modelSaid,
  reportEvent,
  textLines,
  texts,
  unknownRequest,
  usageEvent,
  word
} from './program-codex.js'
import {codes} from './engine-contract.js'

const toolKinds = {
  Bash: 'command',
  Edit: 'files',
  Write: 'files',
  MultiEdit: 'files',
  NotebookEdit: 'files',
  Read: 'read',
  Grep: 'read',
  Glob: 'read',
  WebFetch: 'web',
  WebSearch: 'web'
}
// A question to the person is no yes or no, so Luma cannot show it yet.
const unshown = ['AskUserQuestion']

const NOT_KEPT = 'The program did not keep the chosen mode. Work may have begun.'
const count = n => Number.isSafeInteger(n) && n >= 0

// Input holds what was read from and written to a cache. cost is that of the whole launch.
function usageOf(result, ran) {
  const u = result.usage
  const read = u?.cache_read_input_tokens
  const written = u?.cache_creation_input_tokens
  const usd = result.total_cost_usd
  return usageEvent({
    model: ran,
    input: count(u?.input_tokens)
      ? u.input_tokens + (count(read) ? read : 0) + (count(written) ? written : 0)
      : undefined,
    output: u?.output_tokens,
    cached: read,
    cacheWrite: written,
    cost:
      typeof usd === 'number' && usd >= 0 && usd <= 1_000_000
        ? {currency: 'USD', amount: usd > 0 ? Math.max(1, Math.round(usd * 1_000_000)) : 0}
        : null
  })
}

// What a card offers where claude says what would allow this from now on.
const lastingChoices = [
  {id: 'once', label: 'Allow once'},
  {id: 'always', label: 'Always allow'}
]

// Luma's tools beside the person's own servers, never in place of them. Luma's gate judges each call and raises its
// own card, so the program asks nothing about them.
const lumaTools = mcp => [
  '--mcp-config',
  // Loaded from the start: a model that has to search for a tool may find one of the two steps and miss the other.
  JSON.stringify({mcpServers: {[mcp.name]: {command: mcp.command, args: mcp.args, env: mcp.env, alwaysLoad: true}}}),
  '--allowedTools',
  'mcp__' + mcp.name
]

function open({launch, help, folder, mcp = null}) {
  const asks = claude.asks(help)
  const waiting = prompts()
  const model = named(launch.model)
  const mode = chosen(launch)
  const pieces = deltas()
  let answer = ''
  let ran = /** @type {string | null} */ (null)
  let stopped = false
  let done = false
  let lowered = false

  const respond = response => JSON.stringify({type: 'control_response', response})
  const decide = (requestId, response) => respond({subtype: 'success', request_id: requestId, response})
  const deny = (requestId, message = 'Declined.') => decide(requestId, {behavior: 'deny', message})
  const interrupt = () =>
    asks ? [JSON.stringify({type: 'control_request', request_id: 'luma_stop', request: {subtype: 'interrupt'}})] : []

  function words(name, input) {
    // The whole input: a field beside the command can change what is approved. The request names no folder.
    if (name === 'Bash') return ['command', JSON.stringify(input)]
    const path = input?.file_path ?? input?.notebook_path
    if (toolKinds[name] === 'files' && typeof path === 'string') return ['files', path]
    return ['tool', name + ' ' + JSON.stringify(input)]
  }

  function control(got, events, write) {
    const request = got.request
    if (
      request?.subtype === 'can_use_tool' &&
      typeof request.tool_name === 'string' &&
      !unshown.includes(request.tool_name)
    ) {
      const suggested = request.permission_suggestions
      const lasting = Array.isArray(suggested) && suggested.length ? suggested : null
      const held = {id: got.request_id, input: request.input, lasting}
      events.push(waiting.add(...words(request.tool_name, request.input), held, lasting ? lastingChoices : []))
      return
    }
    events.push(unknownRequest())
    write.push(
      request?.subtype === 'can_use_tool'
        ? deny(got.request_id)
        : respond({subtype: 'error', request_id: got.request_id, error: 'Not supported'})
    )
  }

  function take(got, events, write) {
    if (got.type === 'system' && got.subtype === 'init') {
      ran = modelSaid(got.model)
      const said = word(got.permissionMode)
      if (said) events.push(modeSaid('it runs in the mode ' + said))
      // The goal is out by now, so a mode that was not kept is stopped here.
      if (!stopped && mode && said && said !== mode) {
        // Full that was not kept is the program in its own mode, which asks as it is set up to. It goes on.
        if (mode === 'bypassPermissions') lowered = true
        else {
          done = true
          write.push(...interrupt())
          events.push(reportEvent(NOT_KEPT, true))
        }
      }
    } else if (got.type === 'stream_event') {
      // What a child agent says is not the answer.
      if (got.parent_tool_use_id) return
      const event = got.event
      if (event?.type === 'content_block_start' && event.content_block?.type === 'text') pieces.pause()
      else if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta')
        events.push(...pieces.of(event.delta.text))
    } else if (got.type === 'assistant') {
      const parts = got.message?.content
      if (!Array.isArray(parts)) return
      for (const part of parts) if (part.type === 'tool_use') events.push(progress(toolKinds[part.name]))
      const said = parts
        .filter(part => part.type === 'text')
        .map(part => part.text)
        .join('')
      // What a child agent says is not the answer.
      if (said && !got.parent_tool_use_id) answer = said
    } else if (got.type === 'control_request') control(got, events, write)
    else if (got.type === 'control_cancel_request') waiting.drop(held => held.id === got.request_id)
    else if (got.type === 'result') {
      done = true
      waiting.all()
      const failed = got.subtype !== 'success' || got.is_error !== false
      events.push(usageOf(got, ran))
      // A failed result carries the program's diagnostic, which may name keys and paths. It is not the answer.
      const last = failed ? answer : got.result
      if (!(stopped && failed)) events.push(reportEvent(lowered ? OWN_MODE + '\n\n' + (last ?? '') : last, failed))
    }
  }

  return {
    args: [
      '--print',
      '--input-format',
      asks ? 'stream-json' : 'text',
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      ...(/--include-partial-messages(?![\w-])/.test(help) ? ['--include-partial-messages'] : []),
      ...(folder && /--add-dir(?![\w-])/.test(help) ? ['--add-dir', folder] : []),
      ...(mcp && /--mcp-config(?![\w-])/.test(help) ? lumaTools(mcp) : []),
      ...(asks ? ['--permission-prompts', 'host', '--permission-prompt-tool', 'stdio'] : []),
      ...(model ? ['--model', model] : []),
      ...(launch.effort ? ['--effort', launch.effort] : []),
      ...(mode ? ['--permission-mode', mode] : [])
    ],
    first: asks
      ? [
          JSON.stringify({
            type: 'user',
            message: {role: 'user', content: texts(launch).map(text => ({type: 'text', text}))}
          })
        ]
      : textLines(launch),
    line(text) {
      const got = parsed(text)
      const events = []
      const write = []
      if (!done) take(got, events, write)
      return {events, write, done}
    },
    answer({prompt, decision, choice, expired}) {
      const held = waiting.take(prompt)
      if (!held) return []
      const picked = expired
        ? null
        : decision === 'approve' && !held.lasting
          ? 'once'
          : decision === 'choose' && held.lasting && lastingChoices.some(one => one.id === choice)
            ? choice
            : null
      if (!picked) return [deny(held.id, !expired && decision === 'decline' ? codes.declined.sentence : undefined)]
      return [
        decide(held.id, {
          behavior: 'allow',
          updatedInput: held.input,
          ...(picked === 'always' ? {updatedPermissions: held.lasting} : {})
        })
      ]
    },
    stop() {
      stopped = true
      return done ? [] : interrupt()
    }
  }
}

export const claude = {
  id: 'claude',
  asking: ['acceptEdits', 'plan'],
  asks: help => /--permission-prompts(?![\w-])/.test(help) && /--input-format(?![\w-])/.test(help),
  open
}

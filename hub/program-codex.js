// The ADAPTER of codex (Contract 5.19): no process, no clock and no file. It turns lines into events and lines.
// Where the program can ask, it is spoken to as `app-server` over JSON-RPC. Else it runs one way, as today.
//
// The helpers at the top serve the adapters of claude and gemini-cli too.

const UNKNOWN = 'It asked for something that Luma cannot show. Luma said no.'
export const FAILED = 'The program said that its turn failed.'
// A chosen mode that the program says it does not run in, told before the goal was sent.
export const NOT_TAKEN = 'The program did not take the chosen mode, so nothing was sent to it.'
// Said above the answer where full access was asked for and a rule of this computer gave the program's own mode.
export const OWN_MODE = 'Full access is not allowed on this computer, so this ran in the program’s own mode.'

const doing = {
  command: 'It is running a command.',
  files: 'It is changing files.',
  read: 'It is reading.',
  web: 'It is searching the web.',
  tool: 'It is using a tool.'
}
const asked = {command: 'Run a command', files: 'Change files', tool: 'Use a tool'}

const count = n => Number.isSafeInteger(n) && n >= 0
const counted = n => (count(n) ? n : 'unknown')

export const progress = kind => ({type: 'progress', text: doing[kind] ?? doing.tool})
export const unknownRequest = () => ({type: 'progress', text: UNKNOWN})
// What the program says of its own permission mode. Only a short word is repeated, never other text.
export const word = value => (typeof value === 'string' && /^[A-Za-z_-]{1,32}$/.test(value) ? value : null)
export const modeSaid = text => ({type: 'progress', text: 'The program says ' + text + '.'})

// The model a run says it uses: a short name and never other text. null where it said none.
export const modelSaid = value =>
  typeof value === 'string' && /^[\w.:/[\]-]{1,80}$/.test(value) && value !== 'undisclosed' ? value : null

export function usageEvent({input, output, cached, cacheWrite, cost, model} = {}) {
  return {
    type: 'usage',
    input: counted(input),
    output: counted(output),
    cached: counted(cached),
    source: 'provider',
    ...(count(cacheWrite) ? {cacheWrite} : {}),
    ...(cost ? {cost} : {}),
    ...(modelSaid(model) ? {model} : {})
  }
}

export const reportEvent = (text, failed) => ({
  type: 'report',
  text: typeof text === 'string' && text ? text : failed ? FAILED : '',
  outcome: failed ? 'failed' : 'reported',
  files: []
})

export const named = value => (value && value !== 'undisclosed' ? value : null)
export const chosen = launch => (launch.mode === 'default' ? null : launch.mode)

// The earlier words of the chat, the owner's standing instructions, then the goal and each input, once each. `saved` is where the runner wrote a file.
export const texts = launch => [
  ...(launch.continuity ? [launch.continuity] : []),
  ...(launch.guidance ? [launch.guidance] : []),
  launch.goal,
  ...launch.inputs.map(input => input.name + '\n' + (input.saved ? 'Attached file: ' + input.saved : input.text))
]
export const textLines = launch => texts(launch).join('\n').split('\n')

// The words of an answer as they come. After a pause, the next ones begin a new paragraph.
export function deltas() {
  let spoke = false
  let paused = false
  return {
    pause() {
      paused = spoke
    },
    of(text) {
      if (typeof text !== 'string' || !text) return []
      const piece = (paused ? '\n\n' : '') + text
      paused = false
      spoke = true
      return [{type: 'delta', text: piece}]
    }
  }
}

export function parsed(line) {
  const got = JSON.parse(line)
  return got && typeof got === 'object' ? got : {}
}

// The prompts that wait. One that was answered or withdrawn is gone.
export function prompts() {
  const open = new Map()
  let number = 0
  return {
    add(kind, words, held, choices = []) {
      const prompt = 'prompt_' + ++number
      open.set(prompt, held)
      return {type: 'prompt', prompt, text: asked[kind] + '\n' + words, choices, expires: 0}
    },
    take(prompt) {
      const held = open.get(prompt)
      open.delete(prompt)
      return held
    },
    drop(match) {
      for (const [prompt, held] of open) if (match(held)) open.delete(prompt)
    },
    all() {
      const held = [...open.values()]
      open.clear()
      return held
    }
  }
}

const itemKinds = {
  commandExecution: 'command',
  command_execution: 'command',
  fileChange: 'files',
  file_change: 'files',
  webSearch: 'web',
  web_search: 'web',
  mcpToolCall: 'tool',
  mcp_tool_call: 'tool',
  collabAgentToolCall: 'tool',
  collab_tool_call: 'tool'
}
const approvals = {
  'item/commandExecution/requestApproval': 'command',
  'item/fileChange/requestApproval': 'files'
}
// What thread/start takes for each listed mode.
const threadMode = mode =>
  mode === 'automatic'
    ? {sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review'}
    : mode === 'danger-full-access'
      ? {sandbox: mode, approvalPolicy: 'never'}
      : {sandbox: mode}
// The sandbox that codex says it runs in, for each listed mode.
const sandboxSaid = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  automatic: 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess'
}

// What codex says a command may be answered with, beyond once: id -> the label and the decision.
function lasting(available) {
  const offered = new Map([['accept', {label: 'Allow once', decision: 'accept'}]])
  for (const decision of Array.isArray(available) ? available : []) {
    if (decision === 'acceptForSession') offered.set(decision, {label: 'Allow for this run', decision})
    const rule = decision?.acceptWithExecpolicyAmendment
    if (rule) {
      const start = rule.execpolicy_amendment
      const label = Array.isArray(start) ? 'Always allow commands that start with ' + start.join(' ') : 'Always allow'
      offered.set('acceptWithExecpolicyAmendment', {label, decision})
    }
  }
  return offered.size > 1 ? offered : new Map()
}

// Luma's tools for this one run, as `-c` overrides of the configuration. Luma's gate judges each call, so the program
// asks nothing about them. A JSON string or list of strings is also TOML.
function lumaTools(mcp) {
  if (!mcp) return []
  const at = 'mcp_servers.' + mcp.name + '.'
  return [
    ['command', mcp.command],
    ['args', mcp.args],
    ...Object.entries(mcp.env).map(([key, value]) => ['env.' + key, value]),
    ['default_tools_approval_mode', 'approve']
  ].flatMap(([key, value]) => ['-c', at + key + '=' + JSON.stringify(value)])
}

// `exec --json`: the goal on the input, which the runner then ends.
function oneWay(launch, help, mcp) {
  // Full means no sandbox and no question. Where the help lists the flag for both, that one is passed.
  const bypass = '--dangerously-bypass-approvals-and-sandbox'
  const flags = mode =>
    mode === 'automatic'
      ? ['--approve-for-me']
      : mode === 'danger-full-access' && help.includes(bypass)
        ? [bypass]
        : ['--sandbox', mode]
  const model = named(launch.model)
  const mode = chosen(launch)
  let answer = ''
  let stopped = false
  return {
    args: [
      'exec',
      '--json',
      '--ephemeral',
      '--skip-git-repo-check',
      ...lumaTools(mcp),
      ...(mode === null ? [] : flags(mode)),
      ...(model ? ['--model', model] : []),
      ...(launch.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(launch.effort)] : []),
      '-'
    ],
    first: textLines(launch),
    line(text) {
      const got = parsed(text)
      const events = []
      let done = false
      if (got.type === 'item.started' && itemKinds[got.item?.type]) events.push(progress(itemKinds[got.item.type]))
      else if (got.type === 'item.completed' && got.item?.type === 'agent_message') answer = got.item.text
      else if (got.type === 'turn.completed' || got.type === 'turn.failed') {
        const u = got.usage
        events.push(
          usageEvent({
            input: u?.input_tokens,
            output: u?.output_tokens,
            cached: u?.cached_input_tokens,
            cacheWrite: u?.cache_write_input_tokens
          })
        )
        const failed = got.type === 'turn.failed'
        if (!(stopped && failed)) events.push(reportEvent(answer || got.error?.message, failed))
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

function appServer(launch, mcp) {
  const waiting = prompts()
  const changes = new Map() // item ID -> the files that it would change
  const pieces = deltas()
  let speaking = null // the ID of the message that the last piece belongs to
  let thread = null
  // The model that the thread was started with, as the program says it.
  let ran = null
  let turn = null
  let answer = ''
  let counts = false
  let stopped = false
  let done = false
  let lowered = false
  let id = 0
  const request = (method, params) => JSON.stringify({id: ++id, method, params})
  const reply = (to, result) => JSON.stringify({id: to, result})

  const initialize = request('initialize', {
    clientInfo: {name: 'luma', version: '1'},
    capabilities: {experimentalApi: true, requiredHumanApproval: true}
  })
  const interrupt = () => request('turn/interrupt', {threadId: thread, turnId: turn})

  function response(got, events, write) {
    if (got.id > 3) return
    if (got.error) {
      // The program's own words say what it did not take, such as a model that it does not know.
      if (!stopped) events.push(reportEvent(answer || got.error.message, true))
      done = true
    } else if (stopped && got.id < 3) {
      // Nothing more is sent once a stop was asked: no thread and no goal.
      done = true
    } else if (got.id === 1) {
      const model = named(launch.model)
      const mode = chosen(launch)
      write.push(
        JSON.stringify({method: 'initialized', params: {}}),
        request('thread/start', {ephemeral: true, ...(model ? {model} : {}), ...(mode ? threadMode(mode) : {})})
      )
    } else if (got.id === 2) {
      // A thread that would be kept is not used.
      if (got.result?.thread?.ephemeral !== true) {
        events.push(reportEvent('', true))
        done = true
        return
      }
      // A chosen mode that the program does not run in stops the run before the goal.
      const mode = chosen(launch)
      if (
        mode &&
        ((sandboxSaid[mode] && got.result.sandbox?.type !== sandboxSaid[mode]) ||
          // Full is full only where the program also says that it will not ask.
          (mode === 'danger-full-access' && got.result.approvalPolicy !== 'never'))
      ) {
        // Full that was not taken only asks more, so the goal goes on in what the program's rules allow.
        if (mode !== 'danger-full-access') {
          events.push(reportEvent(NOT_TAKEN, true))
          done = true
          return
        }
        lowered = true
      }
      thread = got.result.thread.id
      ran = got.result.model
      const approval = word(got.result.approvalPolicy)
      const sandbox = word(got.result.sandbox?.type)
      if (approval && sandbox) events.push(modeSaid('approvals ' + approval + ', sandbox ' + sandbox))
      write.push(
        request('turn/start', {
          threadId: thread,
          ...(launch.effort ? {effort: launch.effort} : {}),
          input: texts(launch).map(text => ({type: 'text', text, text_elements: []}))
        })
      )
    } else if (got.id === 3) {
      turn = got.result?.turn?.id ?? null
      // A stop that came while turn/start was out.
      if (stopped && turn) write.push(interrupt())
    }
  }

  // The words of what is asked, or null where Luma cannot show all of it.
  function words(kind, p) {
    if (p?.threadId !== thread || p.turnId !== turn) return null
    if (p.environmentId != null && p.environmentId !== 'local') return null
    if (kind === 'files') return (p.grantRoot == null && changes.get(p.itemId)) || null
    // Another kind, such as input to a running command, would hide what is approved.
    if (p.kind != null && p.kind !== 'command' && p.kind !== 'humanCommand') return null
    if (p.additionalPermissions != null || p.networkApprovalContext != null) return null
    if (Array.isArray(p.availableDecisions) && !p.availableDecisions.includes('accept')) return null
    return typeof p.command === 'string' && typeof p.cwd === 'string' ? p.cwd + ': ' + p.command : null
  }

  function serverRequest(got, events, write) {
    const kind = Object.hasOwn(approvals, got.method) ? approvals[got.method] : null
    const said = kind && words(kind, got.params)
    if (said) {
      const offered = kind === 'command' ? lasting(got.params.availableDecisions) : new Map()
      const choices = [...offered].map(([id, {label}]) => ({id, label}))
      events.push(waiting.add(kind, said, {id: got.id, offered}, choices))
    } else {
      events.push(unknownRequest())
      write.push(
        kind
          ? reply(got.id, {decision: 'decline'})
          : JSON.stringify({id: got.id, error: {code: -32601, message: 'Not supported'}})
      )
    }
  }

  function notification({method, params: p}, events) {
    if (method === 'serverRequest/resolved') return waiting.drop(held => held.id === p?.requestId)
    if (!thread || p?.threadId !== thread) return
    if (method === 'item/started') {
      const item = p.item
      if (item?.type === 'fileChange' && Array.isArray(item.changes))
        changes.set(item.id, item.changes.map(change => change.path).join('\n'))
      if (itemKinds[item?.type]) events.push(progress(itemKinds[item.type]))
    } else if (method === 'item/agentMessage/delta') {
      if (p.itemId !== speaking) pieces.pause()
      speaking = p.itemId
      events.push(...pieces.of(p.delta))
    } else if (method === 'item/completed') {
      const item = p.item
      if (item?.type === 'agentMessage' && (item.phase == null || item.phase === 'final_answer')) answer = item.text
    } else if (method === 'thread/tokenUsage/updated') {
      const total = p.tokenUsage?.total
      counts = true
      events.push(
        usageEvent({
          model: ran,
          input: total?.inputTokens,
          output: total?.outputTokens,
          cached: total?.cachedInputTokens,
          cacheWrite: total?.cacheWriteInputTokens
        })
      )
    } else if (method === 'turn/completed') {
      done = true
      waiting.all()
      if (!counts) events.push(usageEvent({model: ran}))
      // Where a stop was asked, only a finished turn gives a report: the runner says 'stopped'.
      const failed = p.turn?.status !== 'completed'
      const said = answer || p.turn?.error?.message
      if (!(stopped && failed)) events.push(reportEvent(lowered ? OWN_MODE + '\n\n' + (said ?? '') : said, failed))
    }
  }

  return {
    args: ['app-server', ...lumaTools(mcp), '--listen', 'stdio://'],
    first: [initialize],
    line(text) {
      const got = parsed(text)
      const events = []
      const write = []
      if (!done) {
        if (!got.method) response(got, events, write)
        else if (got.id != null) serverRequest(got, events, write)
        else notification(got, events)
      }
      return {events, write, done}
    },
    answer({prompt, decision, choice, expired}) {
      const held = waiting.take(prompt)
      if (!held) return []
      const picked = expired
        ? null
        : decision === 'approve' && !held.offered.size
          ? 'accept'
          : decision === 'choose'
            ? held.offered.get(choice)?.decision
            : null
      return [reply(held.id, {decision: picked ?? 'decline'})]
    },
    stop() {
      stopped = true
      return turn && !done ? [interrupt()] : []
    }
  }
}

export const codex = {
  id: 'codex',
  asking: ['read-only', 'workspace-write'],
  // The help is that of `exec`, which does not name app-server. This flag came with the versions that have it.
  asks: help => /--approve-for-me(?![\w-])/.test(help),
  open: ({launch, help, mcp = null}) => (codex.asks(help) ? appServer(launch, mcp) : oneWay(launch, help, mcp))
}

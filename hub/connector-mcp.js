// The Model Context Protocol, tools only. The one file that names it (Contract X). The launcher frames the
// lines and owns the channel; this turns one message into its reply, or into null where none is due.
import {asText, contractVersion} from './engine-contract.js'

const STATELESS = '2026-07-28'
const SESSIONS = ['2025-11-25', '2025-06-18'] // newest first: the one offered for an unknown request
const REVISIONS = [STATELESS, ...SESSIONS]
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'
const SERVER = {name: 'luma', version: String(contractVersion)}
const PARSE = [-32700, 'Parse error']
const INVALID = [-32600, 'Invalid Request']
const NO_METHOD = [-32601, 'Method not found']
const BAD_PARAMS = [-32602, 'Invalid params']
const INTERNAL = [-32603, 'Internal error']
const BAD_VERSION = [-32022, 'Unsupported protocol version']
// Where a client may keep a list: not at all, and never shared between connections.
const CACHE = {ttlMs: 0, cacheScope: 'private'}

class Fault extends Error {
  constructor([code, message], data) {
    super(message)
    this.code = code
    this.data = data
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isId = value => typeof value === 'string' || Number.isInteger(value)

// One field, with the words to pick from as its values: every revision draws that.
const formOf = ({message, options}) => ({
  message,
  requestedSchema: {
    type: 'object',
    properties: {answer: {type: 'string', title: 'Answer', ...(options && {enum: options})}},
    required: ['answer']
  }
})
// A client that names no mode has the form.
const takesForms = capabilities => {
  const named = capabilities?.elicitation
  return isObject(named) && (isObject(named.form) || !Object.keys(named).length)
}

// send writes a request of ours to the client. call(name, input, signal, person) answers a RESULT, or where the
// client is asked in its own result, {question: {message, options}, state}.
export function createCodec({tools, instructions, call, list, send}) {
  const shipped = new Set(tools.map(tool => tool.name))
  const waiting = new Map() // request id -> AbortController of its call
  let session = null // the revision that initialize agreed on
  let asks = false // the client of the session draws a question of ours
  const asked = new Map() // our request id -> what takes its reply
  let sent = 0

  // The client's reply, or null where the question was taken back, the client refused it or has gone.
  function ask(question, signal) {
    if (signal.aborted) return Promise.resolve(null)
    const id = `luma-${++sent}`
    return new Promise(resolve => {
      const back = () => {
        asked.delete(id)
        send({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: id}})
        resolve(null)
      }
      signal.addEventListener('abort', back, {once: true})
      asked.set(id, reply => {
        asked.delete(id)
        signal.removeEventListener('abort', back)
        resolve(reply)
      })
      send({jsonrpc: '2.0', id, method: 'elicitation/create', params: formOf(question)})
    })
  }

  // An error with no id to answer is left out for 2025-06-18, whose schema has no form for it.
  function failure(revision, id, fault) {
    const known = fault instanceof Fault ? fault : new Fault(INTERNAL)
    if (!isId(id) && revision === '2025-06-18') return null
    const error = {code: known.code, message: known.message, ...(known.data && {data: known.data})}
    return {jsonrpc: '2.0', ...(isId(id) && {id}), error}
  }

  async function listed() {
    const names = new Set(await list())
    return tools
      .filter(tool => names.has(tool.name))
      .map(({name, title, description, inputSchema, annotations}) => ({
        name,
        title,
        description,
        inputSchema,
        annotations
      }))
  }

  // A name that is shipped but not listed still goes to the hub: it judges the grant as it stands.
  async function invoke({name, arguments: input = {}}, signal, person) {
    if (!shipped.has(name) || !isObject(input)) throw new Fault(BAD_PARAMS)
    const answer = await call(name, input, signal, person)
    if (answer.question)
      return {
        resultType: 'input_required',
        inputRequests: {luma: {method: 'elicitation/create', params: {mode: 'form', ...formOf(answer.question)}}},
        requestState: answer.state
      }
    return {content: [{type: 'text', text: asText(answer)}], structuredContent: answer, isError: answer.error}
  }

  async function stateless(method, params, signal) {
    const requested = params._meta[VERSION_KEY]
    if (requested !== STATELESS) {
      if (typeof requested !== 'string') throw new Fault(BAD_PARAMS)
      throw new Fault(BAD_VERSION, {requested, supported: REVISIONS})
    }
    if (!isObject(params._meta[CAPABILITIES_KEY])) throw new Fault(BAD_PARAMS)
    const complete = fields => ({resultType: 'complete', ...fields})
    if (method === 'server/discover')
      return complete({
        supportedVersions: REVISIONS,
        capabilities: {tools: {}},
        instructions,
        ...CACHE,
        _meta: {'io.modelcontextprotocol/serverInfo': SERVER}
      })
    if (method === 'tools/list') return complete({tools: await listed(), ...CACHE})
    if (method === 'tools/call') {
      // Here the client is asked in the result, and its next call of the tool carries the answer.
      const resume =
        typeof params.requestState === 'string'
          ? {state: params.requestState, reply: params.inputResponses?.luma ?? null}
          : null
      const person = takesForms(params._meta[CAPABILITIES_KEY]) ? {resume} : null
      return complete(await invoke(params, signal, person))
    }
    throw new Fault(NO_METHOD)
  }

  async function inSession(method, params, signal) {
    if (method === 'initialize') {
      if (typeof params.protocolVersion !== 'string') throw new Fault(BAD_PARAMS)
      session = SESSIONS.includes(params.protocolVersion) ? params.protocolVersion : SESSIONS[0]
      asks = takesForms(params.capabilities)
      return {protocolVersion: session, capabilities: {tools: {}}, serverInfo: SERVER, instructions}
    }
    if (method === 'ping') return {}
    // Without a session and without the fields of a stateless request, nothing says which revision this is.
    if (method === 'server/discover' || (!session && (method === 'tools/list' || method === 'tools/call'))) {
      throw new Fault(BAD_PARAMS)
    }
    if (method === 'tools/list') return {tools: await listed()}
    if (method === 'tools/call') return invoke(params, signal, asks ? {ask} : null)
    throw new Fault(NO_METHOD)
  }

  // message is a parsed message, or the line itself, so that a line that is no JSON gets its error here.
  async function receive(message) {
    if (typeof message === 'string') {
      try {
        message = JSON.parse(message)
      } catch {
        return failure(session, null, new Fault(PARSE))
      }
    }
    if (!isObject(message)) return failure(session, null, new Fault(INVALID))
    const {jsonrpc, id, method, params = {}} = message
    // A reply to a question of ours. An error is no answer.
    if (method === undefined && ('result' in message || 'error' in message)) {
      asked.get(id)?.(isObject(message.result) ? message.result : null)
      return null
    }
    if (jsonrpc !== '2.0' || typeof method !== 'string' || ('id' in message && !isId(id))) {
      return failure(session, id, new Fault(INVALID))
    }
    if (!('id' in message)) {
      if (method === 'notifications/cancelled') waiting.get(params?.requestId)?.abort()
      return null
    }
    const modern = isObject(params) && params._meta?.[VERSION_KEY] !== undefined
    const revision = modern ? STATELESS : session
    const controller = new AbortController()
    waiting.set(id, controller)
    try {
      if (!isObject(params)) throw new Fault(BAD_PARAMS)
      const value = await (modern ? stateless : inSession)(method, params, controller.signal)
      // A cancelled request gets no reply.
      return controller.signal.aborted ? null : {jsonrpc: '2.0', id, result: value}
    } catch (fault) {
      return controller.signal.aborted ? null : failure(revision, id, fault)
    } finally {
      waiting.delete(id)
    }
  }

  // The client has gone: nothing that was asked is answered any more.
  function close() {
    for (const take of [...asked.values()]) take(null)
  }

  return {receive, close}
}

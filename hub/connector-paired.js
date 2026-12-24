// Contract 5.24, the coordinator's end of the carried call: what a paired machine's agent sends is judged here, by
// the pairing that carried it and never by what the message says. There is no session: each message is stamped anew.
// No type check here: this file imports the registry, whose rows hold the words for a model.
import {registry} from './action-registry.js'
import {classOf} from './connector-carried.js'
import {revision} from './connector-tools.js'
import {contractVersion} from './engine-contract.js'
import {sha} from './engine-identity.js'

// The fields of each message besides v, id and type.
const FORMS = {
  home: [],
  hello: ['label', 'served', 'inside'],
  list: ['label', 'served', 'inside'],
  call: ['label', 'served', 'inside', 'tool', 'input']
}
// Those of a run that this coordinator started on the sender: its capability in the place of a name.
const LENT = {
  hello: ['capability', 'served', 'peer'],
  list: ['capability', 'served', 'peer'],
  call: ['capability', 'served', 'peer', 'tool', 'input']
}
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const isText = value => typeof value === 'string' && value.length > 0
// input is left out: it is read only after the stamp.
const VALID = {
  label: isText,
  served: value => value === null || isText(value),
  inside: value => value === null || typeof value === 'boolean',
  tool: isText,
  capability: isText,
  peer: value => value === null || (isObject(value) && Number.isInteger(value.pid) && typeof value.path === 'string')
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// The rows of a tool, by the name that the launcher lists it under.
const rowsOf = new Map()
for (const row of registry.actions) {
  const name = row.family === 'none' ? row.id.replaceAll('.', '_') : row.family
  rowsOf.set(name, [...(rowsOf.get(name) ?? []), row])
}
// The class and the size of a call come from the rows of its tool, before its input is read. A tool of several rows
// is as large as its largest and is a read only where each row is one. A name that is no tool is small work, and
// the gate refuses it.
function placeOf(tool) {
  const rows = rowsOf.get(tool) ?? []
  const classes = rows.map(row => classOf({action: row.id, effect: row.effect}))
  const row = rows.find(one => one.size === 'large') ?? rows[0]
  return {
    action: row?.id,
    class: classes.includes('control')
      ? 'control'
      : rows.length && classes.every(one => one === 'read')
        ? 'read'
        : 'work'
  }
}

export function createPaired({host, home, prove, watch, carried, clock, constellation}) {
  // Kept by the connection ID of each good stamp, as the local door keeps them (Contract 5.6).
  const served = new Map(),
    seen = new Set()

  async function receive({sender, message, bytes, signal = new AbortController().signal}) {
    const re = isObject(message) && typeof message.id === 'string' && ID.test(message.id) ? message.id : null
    const answer = body => ({v: contractVersion, re, ...body})
    // THE ONE NO: for every refusal of the sender and of the stamp, an unknown label among them.
    const no = () => answer({code: 'not_connected'})

    // 1. The sender, as the authenticated pairing shows it.
    if (
      !(
        sender?.native === true &&
        sender.deviceClass === 'desktop' &&
        sender.standing === 'owner' &&
        sender.shares === 0
      )
    )
      return no()

    // The form. The keys are counted and input is not read.
    const fields = isObject(message) ? Object.keys(message).filter(name => !['v', 'id', 'type'].includes(name)) : []
    const lent = fields.includes('capability')
    const forms = lent ? LENT : FORMS
    const form =
      re !== null && message.v === contractVersion && Object.hasOwn(forms, message.type) ? forms[message.type] : null
    if (
      !form ||
      fields.length !== form.length ||
      !form.every(name => fields.includes(name) && (name === 'input' || VALID[name](message[name])))
    )
      return answer({code: 'invalid_input'})

    if (message.type === 'home') {
      const {tag, workspace, open, epoch} = home(sender)
      const proved = prove(re)
      return answer({
        ok: true,
        home: {tag, workspace, open, epoch, statement: proved?.statement ?? null, proof: proved?.proof ?? null}
      })
    }

    // 2 and 3. The size, then a place of its class, counted apart from the queue of the device.
    const call = message.type === 'call'
    const place = call ? placeOf(message.tool) : {action: undefined, class: 'read'}
    const taken = carried.take({
      id: re,
      connection: lent ? sha(message.capability) : message.label,
      pairing: sender.id,
      class: place.class,
      action: place.action,
      bytes,
      at: clock.now()
    })
    if (!taken.ok) return answer({code: taken.code})
    try {
      // 4. The watch first, so that a device that was removed or an account that ended counts before this message.
      await watch()
      // A caller that may stand inside a run of Luma is not connected on this door by a name. A run's capability is
      // judged as one that came to the door of this computer (Contract M).
      if (!lent && message.inside !== false) return no()
      const named = {
        via: 'paired',
        account: {id: sender.accountId, standing: sender.standing},
        constellation,
        workspace: home(sender).workspace,
        machine: sender.id,
        deviceClass: 'desktop',
        shares: sender.shares,
        label: message.label,
        handle: null,
        capability: null,
        peer: null,
        insideRun: message.inside,
        proof: null
      }
      // The first peer that presents a capability holds it, so the peer of another computer says which one it is.
      const run = lent && {
        ...named,
        via: 'bridge',
        machine: host.machine,
        deviceClass: 'hub',
        shares: 0,
        label: null,
        capability: message.capability,
        peer: message.peer && {pid: message.peer.pid, path: sender.id + ':' + message.peer.path},
        insideRun: true
      }
      const channel = run || named
      const who = host.stamp(channel)
      if (!who.ok) return no()
      const connection = who.requester.id
      // The stamp finds an ended connection by its label too. It has no door any more.
      if (!lent && host.view.connection(connection)?.base !== 'active') return no()

      if (!call) {
        if (!lent && message.served !== null) served.set(connection, message.served)
        const described = await host.contract.describe({channel, requester: who.requester, input: {}, signal})
        if (described.problem !== null) return answer({code: described.problem})
        if (!lent && message.type === 'hello') seen.add(connection)
        const tools = described.data.find(item => item.kind === 'tools')?.value ?? []
        return answer({ok: true, revision, tools: tools.map(tool => tool.name)})
      }

      // 5. The call. Its input is read here for the first time.
      const {input} = message
      if (!isObject(input)) return answer({code: 'invalid_input'})
      const result = await host.toolCall({channel, requester: who.requester, tool: message.tool, input, signal})
      return answer({result})
    } finally {
      carried.done({pairing: sender.id, id: re})
    }
  }

  return {
    receive,
    served: connection => served.get(connection) ?? null,
    seen: connection => seen.has(connection),
    waiting: () => carried.waiting()
  }
}

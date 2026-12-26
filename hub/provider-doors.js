// These entries are the owner's alone and neither take nor give a key: what is handed in is copied field by field.

import {createHash} from 'node:crypto'
import {takesPdf} from './engine-routes.js'
import {noteOf, providerNames} from './provider-catalogue.js'
import {choiceOf, choose, explain, features} from './provider-choices.js'

const PAGE = 25
const AGAIN_AFTER = 5_000

const refused = (code, status = code === 'not_owner' ? 403 : 400) => Object.assign(Error(code), {code, status})
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const unique = values => [...new Set(values)]

const text = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const orNone = test => value => value === undefined || value === null || test(value)
const query = value => typeof value === 'string' && value.length <= 256
const flag = value => typeof value === 'boolean'
const toolIds = value => Array.isArray(value) && value.length <= 24 && value.every(text)
// choose judges the value by its name. It only has to be there.
const given = value => value !== undefined

// Exactly these fields, each of its kind.
function check(input, fields) {
  if (
    !isObject(input) ||
    !Object.keys(input).every(name => Object.hasOwn(fields, name)) ||
    !Object.entries(fields).every(([name, test]) => test(input[name]))
  )
    throw refused('invalid_input')
}

// members: a member asks too, and the run cuts what it tells and takes to their machines.
function entry(fields, run, {read = true, through = null, lane = null, members = false} = {}) {
  return Object.freeze({
    read,
    long: false,
    through,
    lane: () => lane,
    run: async call => {
      const {requester, input} = call
      const standing = requester?.account?.standing
      if (
        !['coordinator', 'web'].includes(requester?.kind) ||
        (standing !== 'owner' && !(members && standing === 'member'))
      )
        throw refused('not_owner')
      check(input, fields)
      return run(call)
    }
  })
}

const pick = (value, names) => Object.fromEntries(names.map(name => [name, value[name]]))
const usable = route => route.allowed === 'yes' && route.ready !== 'no' && route.available !== 'no'
const stored = view => {
  const row = view.text('text_choices')
  return row ? JSON.parse(row.text).settings : {}
}
const PIN = ['machine', 'provider', 'model', 'effort', 'mode']

// The level that a name is of, asked for that subject alone.
function subjectOf(name) {
  const [, group, ...rest] = name.split('.')
  const id = rest.join('.')
  if (group === 'chat') return {chat: id}
  if (group === 'automation') return {automation: id}
  if (group === 'feature') return {feature: id}
  if (group === 'role') return {purpose: id}
  return {machine: id}
}

// The app on the coordinator itself: not the portal, a phone, a paired machine, a connection or a run.
const inApp = run => call => {
  if (call.requester.kind !== 'coordinator' || call.channel.via !== 'app') throw refused('not_owner')
  return run(call)
}

/** @param {{catalogue: any, usage: any, limits: any, connections: () => any, detected?: any, servers?: any,
 *   tools?: any, probe?: any}} parts */
export function providerDoors({
  catalogue,
  usage,
  limits,
  connections,
  detected = null,
  servers = null,
  tools = null,
  probe = null
}) {
  const nameOf = id => catalogue.machine(id)?.name ?? null

  // view answers setting(name), and names are the settings that are set.
  function choicesOf(view, names) {
    const fixed = [
      'route.role.reasoning-only',
      'route.role.machine-run',
      ...features.map(each => 'route.feature.' + each.action),
      ...catalogue.list().map(id => 'route.machine.' + id)
    ]
    const routes = catalogue.routes(null, view)
    return unique([...fixed, ...names.filter(name => name.startsWith('route.')).sort()]).map(name => {
      const {pin, level} = choiceOf(view, subjectOf(name))
      return {
        name,
        pin: pin && {...pick(pin, PIN), ...(pin.confirmed && {confirmed: true})},
        level,
        explained: explain(view, pin, routes, nameOf)
      }
    })
  }

  function providersOf(view, id, own) {
    const byProvider = Map.groupBy(catalogue.routes(id), route => route.provider)
    return [...byProvider].map(([provider, routes]) => {
      // The state of a provider is that of its best route.
      const best = routes.find(usable) ?? routes[0]
      const {label, type} = providerNames[provider]
      const program = view.setting(`providers.program.${id}.${provider}`)
      const given = view.setting(`providers.consent.${id}.${provider}`)
      const to = catalogue.bound(id, provider),
        note = type === 'cli' ? noteOf(provider, to) : null
      return {
        provider,
        label,
        type,
        state: pick(best, ['found', 'ready', 'allowed', 'available']),
        reason: best.reason,
        seenAt: best.seenAt,
        expires: best.expires,
        models: routes.length,
        holds: unique(routes.flatMap(route => route.holds)),
        modes: unique(routes.flatMap(route => route.permissions)),
        efforts: unique(routes.flatMap(route => route.efforts ?? [])),
        to,
        ...(note ? {note} : {}),
        // Whether a yes stands, was given for another address or key, or never was. Not what was stored.
        consent: given ? (given.to === to ? 'stands' : 'changed') : null,
        program: program
          ? {...pick(program, ['model', 'effort', 'modes']), ...(program.confirmed && {confirmed: true})}
          : null,
        // An AI tool of this computer: the file that a yes starts, and what the tool said of itself.
        ...(id === own && tools?.has(provider) && {tool: tools.info(provider)})
      }
    })
  }

  // What a member is told of AI: the machines ticked for them, and name, model and ready of what runs there.
  function lentList(view, host, hosts) {
    return {
      on: view.setting('providers.on') !== false,
      own: host.machine,
      machines: catalogue.list().flatMap(id => {
        const machine = hosts.has(id) ? catalogue.machine(id) : null
        if (!machine) return []
        const providers = providersOf(view, id, null).map(row =>
          pick(row, ['provider', 'label', 'type', 'state', 'models', 'holds', 'modes', 'efforts'])
        )
        return [{id, ...pick(machine, ['name', 'platform', 'online', 'hosts', 'seenAt']), providers}]
      }),
      choices: [],
      features: [],
      shown: null,
      detected: null,
      connections: [],
      canConnect: false,
      servers: []
    }
  }
  const lentTo = (host, requester) =>
    requester.account.standing === 'member' ? host.parts.access.models(requester.account.id).hosts : null

  async function list({view, host, channel, requester}) {
    const hosts = lentTo(host, requester)
    if (hosts) return lentList(view, host, hosts)
    const own = host.machine
    const settings = stored(view)
    const shown = settings['providers.shown']
    return {
      on: view.setting('providers.on') !== false,
      own,
      machines: catalogue.list().flatMap(id => {
        const machine = catalogue.machine(id)
        return machine
          ? [
              {
                id,
                ...pick(machine, ['name', 'platform', 'online', 'hosts', 'shared', 'seenAt']),
                providers: providersOf(view, id, own)
              }
            ]
          : []
      }),
      choices: choicesOf(view, Object.keys(settings)),
      features: features.map(each => ({...each})),
      shown: shown ? pick(shown, ['custom', 'enabled']) : null,
      detected: detected?.()?.map(row => pick(row, ['id', 'kind', 'name', 'via'])) ?? null,
      connections: (await connections()).map(({provider, model, hasKey}) => ({
        provider,
        label: providerNames[provider]?.label ?? provider,
        model: model ?? null,
        hasKey: hasKey === true
      })),
      canConnect: channel.via === 'app',
      servers: servers?.list() ?? []
    }
  }

  function models({host, requester, input: {machine, provider, cursor = null, query: asked = null}}) {
    const hosts = lentTo(host, requester)
    if (hosts && !hosts.has(machine)) throw refused('not_found')
    const words = (asked ?? '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
    // A digest, so that the cursor of a long query still fits the input that brings it back.
    const filter = createHash('sha256')
      .update(JSON.stringify([machine, provider, words]))
      .digest('hex')
      .slice(0, 24)
    let from = 0
    if (cursor !== null) {
      let after = null
      try {
        after = JSON.parse(Buffer.from(cursor, 'base64url').toString())
      } catch {}
      if (!Array.isArray(after) || after[0] !== filter || !Number.isSafeInteger(after[1]) || after[1] < 0)
        throw refused('invalid_input')
      from = after[1]
    }
    const found = catalogue
      .routes(machine)
      .filter(route => route.provider === provider)
      .map(route => ({
        route: route.id,
        model: route.model,
        label: route.model === 'undisclosed' ? 'Agent default' : route.model,
        efforts: route.efforts ?? [],
        // What a chat can send: a program takes a screen picture, and no picture that a person picked.
        takes: {...route.takes, ...(route.type === 'cli' && {images: false}), pdf: takesPdf(route)},
        context: route.context,
        price: route.price,
        available: route.available,
        reason: route.reason
      }))
      .filter(item => words.every(word => item.label.normalize('NFKC').toLowerCase().includes(word)))
    const to = from + PAGE
    const items = found.slice(from, to)
    return {
      items: hosts
        ? items.map(item =>
            pick(item, ['route', 'model', 'label', 'efforts', 'takes', 'context', 'available', 'reason'])
          )
        : items,
      next: to < found.length ? Buffer.from(JSON.stringify([filter, to])).toString('base64url') : null
    }
  }

  // value without the IDs in enabled that are neither detected nor of a custom row, or null where that is not to be
  // told: the 24 of providers.shown count what is still detected, as today's cap does.
  function stillDetected(value) {
    const here = detected?.()
    if (!here || !Array.isArray(value?.enabled)) return null
    const known = new Set([...here, ...(Array.isArray(value.custom) ? value.custom : [])].map(row => row?.id))
    return {...value, enabled: value.enabled.filter(id => known.has(id))}
  }

  // A member chooses for a chat of their own, on a machine that is ticked for them.
  function theirs(view, host, requester, name, value) {
    const hosts = lentTo(host, requester)
    if (!hosts) return true
    const chat = name.startsWith('route.chat.') ? name.slice('route.chat.'.length) : ''
    const held = view.row('chats', chat)?.account ?? view.run(view.chat(chat)?.runs[0])?.account
    return (
      !!chat &&
      (held === undefined || held === requester.account.id) &&
      (value === null || (value.route === undefined && hosts.has(value.machine)))
    )
  }

  function write({host, requester, input: {name, value}}) {
    return {
      write(view) {
        if (!theirs(view, host, requester, name, value)) return {ok: false, code: 'not_found'}
        // The catalogue and the import write the other two names, and choose knows neither.
        const judge = judged =>
          choose(view, {name, value: judged}, {routes: catalogue.routes(null), bound: catalogue.bound, now: Date.now()})
        let found = judge(value)
        // Only a value that is refused loses IDs, so a program that is away for a while keeps its switch.
        const less = !found.ok && name === 'providers.shown' ? stillDetected(value) : null
        if (less) found = judge(less)
        if (!found.ok) return found
        // The answer shows the choices as they stand once this is written.
        const written = new Map(found.entries.map(each => [each.name, each.value]))
        const after = {setting: each => (written.has(each) ? written.get(each) : view.setting(each))}
        const names = Object.keys(JSON.parse(found.changes[0].value.text).settings)
        // A member hears of their own choice alone.
        const told = requester.account.standing === 'member' ? [name] : names
        const choices = choicesOf(after, told).filter(one => told.includes(one.name))
        return {ok: true, entries: found.entries, changes: found.changes, value: {choices}}
      }
    }
  }

  const asked = new Map()
  function refresh({input: {machine}}) {
    const now = Date.now()
    if (!(now - asked.get(machine) < AGAIN_AFTER)) {
      asked.set(machine, now)
      // The scan goes on: this never rejects and nobody waits for it.
      catalogue.refresh(machine, {asked: true})
    }
    return {started: true}
  }

  const who = ({requester}) => ({account: requester.account.id, standing: requester.account.standing})

  async function reading({input: {machine, provider, refresh}}) {
    if (refresh) await limits.refresh(machine, provider)
    const found = limits.read(machine, provider)
    if (found.ok === false) throw refused(found.code)
    return found
  }

  const writing = {read: false, through: 'live', lane: 'connectors'}

  return Object.freeze({
    'providers.connector.tools': entry({id: text}, ({input}) => servers.tools(input.id)),
    'providers.connector.add': entry(
      {name: text, endpoint: text, consent: value => value === true},
      inApp(({input}) => servers.add(input)),
      writing
    ),
    'providers.connector.remove': entry(
      {id: text},
      inApp(({input}) => servers.remove(input.id)),
      writing
    ),
    'providers.connector.allow': entry(
      {id: text, tools: toolIds},
      ({input}) => servers.allow(input.id, input.tools),
      writing
    ),
    // A tool is added on the computer itself, never through the portal: it names a program that is started.
    'providers.tool.add': entry(
      {name: text, file: text, args: toolIds},
      inApp(async ({input, host}) => {
        const made = await tools.add(input)
        catalogue.refresh(host.machine, {asked: true})
        return made
      }),
      writing
    ),
    'providers.tool.remove': entry(
      {id: text},
      inApp(async ({input, host}) => {
        await tools.remove(input.id)
        catalogue.refresh(host.machine, {asked: true})
        return {}
      }),
      writing
    ),
    'providers.list': entry({}, list, {members: true}),
    // One small call to the AI that answers chats, on a person's press. No word of its reply is handed on.
    'providers.check': Object.freeze({
      ...entry({}, async () => {
        const said = await probe()
        return said.ok ? {ok: true} : {ok: false, code: said.code}
      }),
      long: true
    }),
    'providers.models': entry({machine: text, provider: text, cursor: orNone(text), query: orNone(query)}, models, {
      members: true
    }),
    'providers.choose': entry({name: text, value: given}, write, {
      read: false,
      through: 'setting',
      lane: 'choices',
      members: true
    }),
    'providers.refresh': entry({machine: text}, refresh),
    'providers.usage': entry({}, call => usage.overview(call.view, who(call))),
    'providers.sessions': entry(
      {cursor: orNone(text), query: orNone(query), machine: orNone(text), provider: orNone(text)},
      call => usage.sessions(call.view, {...who(call), ...call.input})
    ),
    'providers.session': entry({id: text}, call => usage.session(call.view, {...who(call), id: call.input.id})),
    'providers.limits': entry({machine: text, provider: text, refresh: flag}, reading)
  })
}

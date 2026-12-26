// Pure and synchronous: it writes nothing.
import {fromConnection} from './engine-contract.js'
import {canonical} from './engine-identity.js'
import {withNamed} from './provider-catalogue.js'

const LEVELS = ['explicit', 'saved', 'feature', 'role', 'machineOverride']
// A message of the owner's own goes to their own program whole, as when they use it themselves: not where they chose
// Answer only or local only, and never a connected program's. A member's goes so on a machine that is ticked for them.
/** @param {{requester: any, input: any, rights?: {all?: boolean, models?: {hosts: Set<string>}} | null}} call */
export const mayGoWhole = ({requester, input, rights = null}) =>
  // A program that the owner allowed all goes as the owner's own chat does.
  (!fromConnection(requester) || rights?.all === true) &&
  (requester.account.standing === 'owner' || !!rights?.models?.hosts.size) &&
  input.answer_only !== true &&
  input.local_only !== true
export const runsWhole = route => route.type === 'cli' && route.holds.includes('machine-run')
// What the program takes, the program takes: no size or kind of Luma's stands before it.
const wholly = (route, {whole}) => whole === true && runsWhole(route)

/** @param {any} route @param {{hosts: Set<string>, local: string | null}} models */
const lentRoute = (route, models) =>
  models.hosts.has(route.host) || (route.host === models.local && route.type === 'local')

const priced = price => price !== null && price !== undefined && price !== 'unpriced' && price !== 'unknown'

// The filters, in their order. The name is the reason of a refusal.
const FILTERS = [
  ['purpose', (route, {purpose}) => route.holds.includes(purpose)],
  // A phone's own AI is never chosen by itself: only the choice of a chat that names it takes it, so no feature,
  // schedule, workflow, helper call or default ever does.
  [
    'own-choice',
    (route, {ofChat, saved}) => route.provider !== 'phone' || (ofChat === true && matches(route, saved ?? {}))
  ],
  // A machine run judges ready and available itself, with its own codes.
  [
    'policy',
    (route, {purpose}) =>
      route.allowed === 'yes' && (purpose !== 'reasoning-only' || (route.ready !== 'no' && route.available !== 'no'))
  ],
  [
    'rights',
    (route, {purpose, rights}) =>
      purpose !== 'machine-run' ||
      rights.providers === 'all' ||
      rights.models?.hosts.has(route.host) ||
      rights.providers.has(route.host + '/' + route.provider)
  ],
  // A member's turn goes to the machines that are ticked for them, and from before invitations to a local model here.
  ['member', (route, {rights}) => !rights.models || lentRoute(route, rights.models)],
  ['data-class', (route, {dataClass}) => dataClass !== 'local-only' || route.type === 'local'],
  ['picked', (route, request) => !request.size.over || wholly(route, request)],
  [
    'modality',
    (route, request) =>
      // size.images counts the pictures that a person picked. A call takes none of them to a program.
      wholly(route, request) ||
      ((!(request.size.images > 0) || (route.takes.images === true && route.type !== 'cli')) &&
        (!(request.size.audio > 0) || route.takes.audio === true) &&
        (!(request.size.pdf > 0) || takesPdf(route)))
  ],
  // A size that nobody reports refuses nothing: the provider says if it is too much.
  [
    'context',
    (route, request) => wholly(route, request) || route.guessed === true || request.size.bytes / 4 <= route.context
  ],
  ['budget', (route, {budget}) => budget.money === null || priced(route.price)]
]

// A choice by name matches no route whose model is undisclosed once it names a model.
const matches = (route, pin) =>
  pin.route !== undefined
    ? route.id === pin.route
    : route.host === pin.machine &&
      route.provider === pin.provider &&
      (pin.model === null || (route.model !== 'undisclosed' && route.model === pin.model))

const refused = (reason, code = 'unsupported') => ({ok: false, code, reason})

// A video or a PDF goes as sound does, because the same providers take the three. null means it cannot go.
const PICTURES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const HEARD = /^(?:audio\/(?:mpeg|mp4|wav|webm|ogg|aac)|video\/(?:mp4|webm|quicktime))$/
// Packed and office files, which no model reads as words: only a program that takes the message whole.
const PACKED =
  /^application\/(?:zip|gzip|x-7z-compressed|x-tar|vnd\.rar|msword|vnd\.ms-|vnd\.openxmlformats|vnd\.oasis)/
export const sendsAs = type =>
  PICTURES.includes(type)
    ? 'image'
    : type === 'application/pdf'
      ? 'pdf'
      : HEARD.test(type)
        ? 'audio'
        : /^(?:image|audio|video)\//.test(type) || PACKED.test(type)
          ? null
          : 'text'
// A PDF goes to a connection of Anthropic or OpenAI that takes pictures, and to whatever takes sound and video. A route
// of another computer takes no pictures, so it takes no PDF here either.
export const takesPdf = route =>
  route.takes?.audio === true ||
  (route.takes?.images === true && route.type === 'api' && ['anthropic', 'openai'].includes(route.provider))
// A reference to a file is a person's pick only in an ask by the app, the portal or a device.
export const picks = requester =>
  !fromConnection(requester) && ['coordinator', 'web', 'device'].includes(requester.kind)
export function createRoutes() {
  return {
    choose(request) {
      // The owner's choice for a feature, a role or a machine names none for a member where it points outside theirs.
      const models = request.rights?.models
      const theirs = models && request.catalogue.filter(route => lentRoute(route, models))
      const level = LEVELS.find(
        name =>
          request[name] != null && // left out counts as null
          (!theirs || name === 'explicit' || name === 'saved' || theirs.some(route => matches(route, request[name])))
      )
      const pin = level && request[level]
      let left = pin ? withNamed(request.catalogue, pin).filter(route => matches(route, pin)) : request.catalogue
      // A card pins a revision: the same route under another one is not what was shown.
      if (pin?.route !== undefined && left.some(route => route.revision !== pin.revision))
        return refused(null, 'stale_revision')
      // reason stays null where the list held nothing to filter.
      let reason = null
      for (const [name, passes] of FILTERS) {
        if (!left.length) break
        left = left.filter(route => passes(route, request))
        if (!left.length) reason = name
      }
      const [route] = left
      if (!route)
        return reason === 'picked'
          ? {...refused(reason, request.size.over.code), at: request.size.over.at}
          : refused(reason)
      const effort = pin?.effort ?? null
      return {ok: true, route: effort === null ? route : {...route, effort}, why: level ?? 'first'}
    },
    // The one place that counts picked files. A row that is not there is left to the gate, which says not_found.
    size(view, {input, requester, rights = null}) {
      const size = {bytes: Buffer.byteLength(canonical(input)), images: 0, audio: 0, pdf: 0}
      if (!picks(requester)) return size
      const free = mayGoWhole({requester, input, rights})
      const seen = new Set()
      for (const [index, {kind, id}] of (input.references ?? []).entries()) {
        if (kind !== 'media' || seen.has(id)) continue
        seen.add(id)
        const row = view.row('media', id)
        if (!row || row.status === 'deleted') continue
        const no = code => ({ok: false, code, at: 'references.' + index})
        // What is held back on this machine does not go out through the portal, as at the door of notes.
        if (requester.kind === 'web' && row.withheld !== false) return no('not_found')
        const as = sendsAs(row.body.type)
        // For a program that takes the message whole these are no refusal: size.over keeps them for every other route.
        // How big a file may be, the provider says.
        const over = as === null ? 'unsupported' : null
        if (over && !free) return no(over)
        if (over) size.over ??= {code: over, at: 'references.' + index}
        if (as === 'image') size.images++
        else if (as === 'pdf') size.pdf++
        // A recording with a transcript can go to every route: as its transcript where the route takes no sound.
        else if (as === 'audio' && !row.body.transcript) size.audio++
      }
      return size
    },
    // An open run keeps the route it holds. Only that route's own record says whether it moved, never a default.
    changed(catalogue, route) {
      const now = withNamed(catalogue, {route: route.id}).find(found => found.id === route.id) ?? null
      const same = now?.revision === route.revision
      return {same, route: now}
    }
  }
}

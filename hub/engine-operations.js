// @ts-check
// Contract K: operation identity and repeats. Every function is synchronous over a view with the
// functions of Contract J, so lookup and reservation stand in one transaction.
/** @import {Clock} from '../types/engine.js' */
import {canonical, sha, keyed, operationId, operationDigest, checkKey} from './engine-identity.js'

const day = 86400000
// No input of the digest. The chat is bound beside it in operation.reserved
const outside = ['key', 'wait', 'separate_from', 'cursor', 'include_text', 'chat']
const keyedOrigins = ['connection', 'bridge', 'client']
const ownStep = ['step', 'bridge', 'commit']
const compared = ['connection', 'bridge']

const refuse = code => ({ok: false, code})
const fromConnection = r => r.kind === 'connection' || r.origin !== 'none'
const connectionOf = r => (r.origin !== 'none' ? r.origin.connection : r.kind === 'connection' ? r.id : null)
const actorKey = r => (fromConnection(r) ? 'connection:' + connectionOf(r) : r.kind + ':' + r.id)

/** @param {{clock: Clock, secret: any, limits: any}} options */
export function createOperations({clock, secret, limits}) {
  function identify({action, input, target, key, fresh, origin}) {
    const words = Object.fromEntries(Object.entries(input).filter(([name]) => !outside.includes(name)))
    const digest = operationDigest(secret, {action: action.id, version: action.version, target, input: words})
    /** @type {(operation: string, keySha?: string | null) => {ok: true, operation: string, digest: string, keySha: string | null}} */
    const found = (operation, keySha = null) => ({ok: true, operation, digest, keySha})
    const [kind] = origin
    if (kind === 'step') return found(operationId(secret, [...origin, digest]))
    // The key of a schedule is the occurrence of its slot, whatever the action's retry says.
    if (kind === 'schedule') {
      if (!checkKey(key).ok || !key.startsWith('occ_')) return refuse('key_required')
      return found(operationId(secret, origin), keyed(secret, 'key', key))
    }
    if (action.retry !== 'keyed') return found(fresh)
    if (!keyedOrigins.includes(kind)) return found(operationId(secret, origin))
    if (!checkKey(key).ok) return refuse('key_required')
    return found(operationId(secret, origin), keyed(secret, 'key', key))
  }

  // FINAL of Contract S: nothing goes on by itself. A blocked state with no reason is a paused run
  function settled(view, stored) {
    const at = ownStep.includes(stored.origin)
      ? view.steps(stored.run).find(step => step.index === stored.step)
      : view.run(stored.run)
    return !!at && !['running', 'waiting'].includes(at.state) && !(at.state === 'blocked' && !at.reason)
  }

  function repeatOf(view, {operation, digest, action, version, chat}) {
    const stored = view.operation(operation)
    if (!stored) return {ok: true, repeat: null}
    if (clock.now() - stored.at > limits.keyDays * day) return refuse('key_expired')
    if (
      stored.digest !== digest ||
      stored.action !== action.id ||
      stored.version !== version ||
      stored.chat !== (chat ?? null)
    )
      return refuse('key_reused')
    return {ok: true, repeat: operation, at: stored.at, settled: settled(view, stored)}
  }

  function conflictOf(view, {requester, operation, digest, origin, separateFrom, decline}) {
    if (!fromConnection(requester)) return {ok: true}
    const now = clock.now()
    if (decline && view.decline(requester.machine, decline, now).until > now) return refuse('declined')
    if (!compared.includes(origin)) return {ok: true}
    const open = view
      .openByDigest(actorKey(requester), digest)
      .find(
        other => other.operation !== operation && other.operation !== separateFrom && compared.includes(other.origin)
      )
    return open ? {ok: false, code: 'possible_repeat', operation: open.operation} : {ok: true}
  }

  function reserve(
    view,
    {
      operation,
      action,
      version,
      target,
      digest,
      input,
      chat,
      origin,
      keySha,
      minted,
      separateFrom,
      deadline,
      base,
      admission,
      requester,
      run,
      commit
    }
  ) {
    const stored = view.operation(operation)
    // A commit whose first Save was refused before its effect is the one ID that is reserved again
    if (stored && !(stored.origin === 'commit' && !view.intents(operation).length))
      throw new Error('This operation is already reserved.')
    const id = 'text_' + operation.slice(3),
      text = canonical(input),
      bytes = Buffer.from(text)
    return {
      entries: [
        {
          type: 'operation.reserved',
          run,
          operation,
          action: action.id,
          version,
          target,
          digest,
          input: id,
          chat: chat ?? null,
          // The first word only: a list of Contract I ends in the key
          origin: (Array.isArray(origin) ? origin[0] : origin) ?? 'none',
          keySha: keySha ?? null,
          minted: !!minted,
          separateFrom: separateFrom ?? null,
          deadline: deadline ?? null,
          base: base ?? null,
          commit: commit ?? null,
          admission: admission ?? null
        }
      ],
      changes: [{table: 'texts', id, value: {id, author: requester.author, text, bytes: bytes.length, sha: sha(bytes)}}]
    }
  }

  const declineDigest = ({action, target, shown}) => keyed(secret, 'decline', {action: action.id, target, shown})

  function declined(view, handoff) {
    const {decline, operation} = view.handoff(handoff)
    if (!decline) return {entries: [], pause: null}
    const {requester} = view.operation(operation)
    const now = clock.now()
    const {recent} = view.decline(requester.machine, decline, now)
    return {
      entries: [{type: 'declined', decline, machine: requester.machine, until: now + limits.declineMs}],
      pause: recent + 1 >= limits.declinesToPause ? connectionOf(requester) : null
    }
  }

  const delivered = (view, operation) => ({
    entries: view.operation(operation).delivered ? [] : [{type: 'delivered', operation}]
  })

  function commitOf({draft, patchDigest, note, base, version}) {
    const target = {kind: 'note', id: note, revision: note === 'new' ? null : base}
    const action = 'notes.save'
    return {
      operation: operationId(secret, ['commit', draft, patchDigest]),
      digest: operationDigest(secret, {action, version, target, input: {patch: patchDigest}}),
      action,
      version,
      target
    }
  }

  return {identify, repeatOf, conflictOf, reserve, declineDigest, declined, delivered, commitOf}
}

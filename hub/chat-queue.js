// @ts-check
// The queued follow-up (Contract 5.13, part 4): one for one chat, kept by the coordinator. It goes once, when the run
// it stands behind has ended, and otherwise it is held with its reason and its text. The key of the send is the ID of
// the item, so a send that a crash cut off gives the same run and never a second one. It answers no card.
import {queue as writeQueue} from './chat-marks.js'
import {ownMode} from './engine-levels.js'
import {createHandoffs} from './engine-handoffs.js'
import {sha} from './engine-identity.js'
import {toInput} from '../web/references.js'

const prefix = 'chatqueue_'
const PURPOSE = 'reasoning-only'

// A card is stale by the same rule as at a press.
const {stale} = createHandoffs(/** @type {any} */ ({}))

/** What the choice of the levels for this chat and machine is, in the three parts that a hold tells apart. */
function scopeWith(levels, view, {chat, machine}) {
  const choices = Object.entries(levels(view, {action: 'luma.ask', chat, automation: null, machine, purpose: PURPOSE}))
  const part = of => sha(Object.fromEntries(choices.map(([level, choice]) => [level, choice ? of(choice) : null])))
  // Where the choice that wins names no mode, the run takes the person's own: a change of that is noticed too.
  const won = choices.find(([, choice]) => choice)?.[1]
  const at = {machine: machine ?? won?.machine, provider: won?.provider, chat, action: 'luma.ask'}
  const own = won?.mode && won.machine === at.machine ? null : ownMode(view, at)
  const permission = part(choice => choice.mode ?? null)
  return {
    machine: part(choice => choice.machine ?? null),
    route: part(({machine: _, mode: __, ...rest}) => rest),
    permission: own ? sha([permission, own]) : permission,
    epoch: view.epoch()
  }
}

const moved = (kept, now) => {
  if (kept.machine !== now.machine || kept.epoch !== now.epoch) return 'machine_changed'
  if (kept.route !== now.route) return 'provider_changed'
  return kept.permission !== now.permission ? 'permission_changed' : null
}

// A page holds a REFERENCE and a run takes {kind, id, revision} (Contract 5.3). One that a run does not take stays as
// it is, so that the start refuses it and nothing is left out in silence.
export const inputReferences = (view, references) =>
  references.map(reference => {
    if (!reference?.v) return reference
    const note =
      reference.kind === 'diagram'
        ? view.rows('notes').find(row => row.body.diagrams?.some(diagram => diagram.id === reference.id))?.id
        : null
    return toInput(reference, {reference, note}) ?? reference
  })

/** @param {string} action @param {string | null} [reason] */
const answer = (action, reason = null) => ({do: action, reason})

export function judge(view, item, {scope, linked}) {
  const operation = view.operation(item.bound)
  if (!operation) return answer('hold', 'not_found')
  const run = view.run(operation.run)
  // One that the person let go as steering goes to a running run too.
  const steers = item.mode === 'steer' && (run.state === 'waiting' || (run.state === 'running' && item.released))
  if ((run.state === 'running' || run.state === 'waiting') && !steers) return answer('wait')
  if (!item.released && !steers) {
    // A paused run has not ended.
    if (run.state === 'blocked' && run.reason === null) return answer('wait')
    if (run.state === 'stopped') return answer('hold', 'stopped')
    if (run.state === 'unknown' || view.steps(run.id).some(step => step.state === 'unknown'))
      return answer('hold', 'unknown')
    if (run.state === 'blocked' || run.state === 'unavailable') return answer('hold', run.reason)
  }
  const changed = moved(item.scope, scope)
  if (changed) return answer('hold', changed)
  if (item.by.via === 'portal' && !linked) return answer('hold', 'link_ended')
  if (!steers) return answer('send')
  // A running run takes words with no card open.
  const open = run.state === 'running' || view.waiting({run: run.id}).some(card => !stale(view, card.id))
  return open ? answer('steer') : answer('refuse', 'stale_card')
}

export function createQueue({journal, contract, stamp, history, levels, linked, channelOf}) {
  const closing = new AbortController()
  // One follower for each chat: wake ends its wait, and it reads the row again.
  const followers = new Map()

  const read = (view, chat) => {
    const text = view.text(prefix + chat)?.text
    return text ? JSON.parse(text) : null
  }
  const scopeOf = (view, of) => scopeWith(levels, view, of)

  // Writes only where the row is still this item in that state, so that a take and a send exclude each other.
  function change(item, from, next) {
    return journal.transact(
      view => {
        const now = read(view, item.chat)
        if (closing.signal.aborted || now?.id !== item.id || now.state !== from) return {value: false}
        const made = writeQueue(view, next, item.chat)
        return made.ok ? {changes: made.changes, value: true} : {value: false}
      },
      {lane: 'owner', flush: true}
    )
  }
  /** @param {any} item @param {string} from @param {string} state @param {string | null} [reason] */
  const set = (item, from, state, reason = null) => change(item, from, {...item, state, reason})

  async function isLinked(item) {
    return item.by.via !== 'portal' || Boolean(await linked(item.by.handle))
  }

  // The sender as it is now, or the code that holds the text.
  /** @returns {any} */
  function sender(item) {
    try {
      const channel = channelOf(item.by)
      const stamped = stamp(channel)
      return stamped.ok ? {channel, requester: stamped.requester} : {code: stamped.code}
    } catch {
      return {code: 'not_connected'}
    }
  }

  async function deliver(item, {channel, requester}) {
    const {signal} = closing
    const {text, references, chat, input, mode, bound, id: key} = item
    let result, opened
    if (mode === 'steer' && steersStill(item)) {
      result = await contract.steer({channel, requester, input: {operation: bound, text, key}, signal})
      opened = !result.problem
    } else if (mode === 'steer' && steered(item)) {
      // The run took the words before it ended: there is nothing more to send.
      opened = true
    } else {
      const {machine, answer_only, local_only} = input
      const taken = inputReferences(journal.view, references)
      const words = {text, references: taken, chat, ...(machine && {machine}), answer_only, local_only}
      const start = {action: 'luma.ask', input: words, key, separateFrom: null, wait: 0, base: null}
      const rest = {deadline: null, minted: false, review: false, tell: 'chat'}
      result = await contract.start({channel, requester, input: {...start, ...rest}, signal})
      opened = Boolean(result.ids.run)
    }
    if (signal.aborted) return
    if (opened) await change(item, 'sent', null)
    else await set(item, 'sent', 'refused', result.problem ?? 'busy')
  }

  // A steer that a restart finds at sent goes to the run again, unless that run has ended meanwhile.
  function steersStill(item) {
    const run = journal.view.run(journal.view.operation(item.bound)?.run)
    return run?.state === 'waiting' || run?.state === 'running'
  }

  function steered(item) {
    const {view} = journal
    const run = view.run(view.operation(item.bound)?.run)
    return Boolean(run?.steers?.some(steer => view.text(steer.text)?.text === item.text))
  }

  // One look at the row. It gives the run to wait for, or null where there is nothing more to do.
  async function look(item) {
    const linkedNow = await isLinked(item)
    if (closing.signal.aborted) return null
    if (item.state === 'sent') {
      const from = linkedNow ? sender(item) : {code: 'link_ended'}
      if (from.code) await set(item, 'sent', 'refused', from.code)
      else await deliver(item, from)
      return null
    }
    const {view} = journal
    const scope = scopeOf(view, {chat: item.chat, machine: item.input.machine})
    const verdict = judge(view, item, {scope, linked: linkedNow})
    if (verdict.do === 'wait') return view.operation(item.bound).run
    if (verdict.do === 'hold' || verdict.do === 'refuse') {
      await set(item, 'waiting', verdict.do === 'hold' ? 'held' : 'refused', verdict.reason)
      return null
    }
    const from = sender(item)
    if (from.code) await set(item, 'waiting', 'held', from.code)
    else if (!history.sees(view, from.requester, item.chat)) await set(item, 'waiting', 'held', 'not_found')
    else if (await change(item, 'waiting', {...item, state: 'sent', operation: null}))
      await deliver({...item, state: 'sent'}, from)
    return null
  }

  const settle = follower => {
    for (const resolve of follower.waiters.splice(0)) resolve()
  }
  // Resolves once the row was judged and either left to wait or done with.
  const judged = follower => new Promise(resolve => follower.waiters.push(resolve))

  async function follow(chat, follower, first) {
    let item = first
    try {
      while (!closing.signal.aborted) {
        follower.again = false
        follower.wait = new AbortController()
        item ??= read(journal.view, chat)
        if (item?.state !== 'waiting' && item?.state !== 'sent') break
        // Listened for before the look, so that an entry of the run during it is not lost.
        const run = journal.view.operation(item.bound)?.run
        const signal = AbortSignal.any([closing.signal, follower.wait.signal])
        const changed = run
          ? journal.changed(run, signal).then(
              () => {},
              () => {}
            )
          : null
        const waits = await look(item)
        item = null
        if (waits) {
          if (!follower.again) settle(follower)
          await changed
          continue
        }
        follower.wait.abort()
        if (!follower.again) break
      }
    } catch {
      // The row stays as it is, and the next wake or start reads it again.
      follower.wait.abort()
    }
    followers.delete(chat)
    settle(follower)
  }

  // A chat that is followed already is judged again. first is a row that was read just now.
  function wake(chat, first = null) {
    if (closing.signal.aborted) return Promise.resolve()
    let follower = followers.get(chat)
    if (follower) {
      follower.again = true
      follower.wait.abort()
      return judged(follower)
    }
    follower = {again: false, wait: new AbortController(), waiters: []}
    followers.set(chat, follower)
    const done = judged(follower)
    follow(chat, follower, first)
    return done
  }

  async function start() {
    const rows = journal.view.rows('texts').filter(row => row.id.startsWith(prefix) && row.text)
    await Promise.all(
      rows.map(row => {
        const item = JSON.parse(row.text)
        return wake(item.chat, item)
      })
    )
  }

  return Object.freeze({start, wake: chat => wake(chat), scopeOf, close: () => closing.abort()})
}

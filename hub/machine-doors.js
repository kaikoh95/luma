// @ts-check
// Contract 5.20: the doors of the class browser over the sessions and the tabs of this machine. The portal reaches
// them over the relay as the app does over HTTP. None reads or writes a workflow.
import {actor} from './engine-contract.js'

const refused = code => Object.assign(Error(code), {code, status: code === 'not_found' ? 404 : 409})
const text = value => typeof value === 'string' && value.length > 0
const whole = value => Number.isSafeInteger(value) && value >= 0
const after = value => value === undefined || value === null || whole(value)
const seconds = value => value === undefined || (typeof value === 'number' && value >= 0 && value <= 25)

// An input of an entry: an object with no field beside the named ones.
function only(input, fields) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Object.keys(input).every(name => fields.includes(name))
  )
    throw refused('invalid_input')
  return input
}
const must = fine => {
  if (!fine) throw refused('invalid_input')
}

// Who sees: the account of the requester, and the app or the one web browser.
const by = ({requester, channel}) => ({
  account: requester.account.id,
  viewer: channel.via === 'app' ? 'app' : channel.handle
})

const answered = result => {
  if (result.ok === false) throw refused(result.code)
  return result
}

const read = run =>
  Object.freeze({read: true, long: false, through: null, lane: () => null, run: async given => run(given)})
// The way live: it acts on what is open at this moment and writes nothing into a store.
const live = (lane, run) =>
  Object.freeze({read: false, long: false, through: 'live', lane, run: async given => run(given)})

export function machineDoors({sessions, tabs}) {
  const open = () => {
    const found = tabs()
    if (!found) throw refused('unsupported')
    return found
  }
  return Object.freeze({
    'browser.sessions': read(async given => {
      const input = only(given.input, ['run', 'after', 'wait'])
      must(
        (input.run === undefined || input.run === null || text(input.run)) && after(input.after) && seconds(input.wait)
      )
      const version = await sessions.changed(input.after ?? null, (input.wait ?? 0) * 1000, given.signal)
      return {sessions: sessions.list(by(given), {run: input.run ?? null}), after: version}
    }),
    'browser.frame': read(async given => {
      const input = only(given.input, ['session', 'after', 'wait'])
      must(text(input.session) && after(input.after) && seconds(input.wait))
      return answered(
        await sessions.frame(
          input.session,
          {after: input.after ?? 0, waitMs: Math.floor((input.wait ?? 0) * 1000)},
          by(given)
        )
      )
    }),
    'browser.control': live(
      () => null,
      async given => {
        const input = only(given.input, ['session', 'revision', 'op'])
        must(text(input.session) && whole(input.revision) && text(input.op))
        return answered(await sessions.control(input.session, {revision: input.revision, op: input.op}, by(given)))
      }
    ),
    'browser.input': live(
      input => (typeof input?.session === 'string' ? 'session:' + input.session : null),
      async given => {
        const input = only(given.input, ['session', 'revision', 'seq', 'input'])
        must(text(input.session) && whole(input.revision))
        return answered(
          await sessions.input(input.session, {revision: input.revision, seq: input.seq, input: input.input}, by(given))
        )
      }
    ),
    'browser.open': live(
      () => 'open',
      async given => {
        const input = only(given.input, ['address'])
        must(text(input.address))
        const opened = answered(
          await open().open({
            address: input.address,
            workspace: given.requester.workspace,
            actor: actor(given.requester)
          })
        )
        return {tab: opened.tab, revision: opened.revision, address: opened.address}
      }
    ),
    // Never close(), which ends the whole browser. A tab of another account answers like one that is gone, so a lost
    // reply may be sent again.
    'browser.close': live(
      () => 'open',
      async given => {
        const input = only(given.input, ['tab'])
        must(text(input.tab))
        const found = open()
        if (found.held(input.tab)?.actor.account !== given.requester.account.id) return {closed: false}
        return {closed: await found.closeTab(input.tab)}
      }
    ),
    'browser.tabs': read(given => {
      only(given.input, [])
      const found = open(),
        account = given.requester.account.id
      // A session names its tab: two tabs can have one origin.
      const busy = new Set(
        sessions
          .list(by(given), {run: null})
          .filter(view => view.state !== 'ended')
          .map(view => view.target.tab)
      )
      return {
        tabs: found
          .list()
          .filter(({tab}) => found.held(tab)?.actor.account === account)
          .map(({tab, revision, origin}) => ({tab, revision, origin, working: busy.has(tab)}))
      }
    })
  })
}

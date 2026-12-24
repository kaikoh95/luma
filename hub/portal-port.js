// @ts-check
// Contract 5.27, part 3: the portal port of Contract 4C over the send of the connector, which puts the coordinator's key
// into the body. An answer that this file does not understand is portal_offline, so that it is never taken for a move.

const wait = 8000
const absent = [400, 404, 405, 501]
const states = ['ended', 'paused', 'suspended']

const failure = code => new Error(code)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string'
const epochOf = value => Number.isSafeInteger(value) && value >= 0
const list = (value, item) => Array.isArray(value) && value.every(item)
const hostOf = value => value === null || (object(value) && text(value.machine) && text(value.key))
const statementOf = value => value === null || object(value)
const rowOf = value => object(value) && text(value.id) && text(value.connection) && states.includes(value.to)
const refused = value => value.ok === false && text(value.code)

const done = answer => answer.ok === true
const promoted = answer => answer.ok === true && epochOf(answer.epoch) && statementOf(answer.statement)
const recorded = answer =>
  answer.ok === true &&
  epochOf(answer.epoch) &&
  hostOf(answer.host) &&
  statementOf(answer.statement) &&
  list(answer.tombstones, text) &&
  list(answer.pending, rowOf) &&
  text(answer.root)

const destinationOf = ({machine, key}) => ({machine, key})

export function createPortal({send, clock}) {
  // One call, at most 8 s. The signal tells send to give up, and an answer that comes later changes nothing.
  async function call(body, options = {}) {
    const sent = new AbortController(),
      timer = new AbortController()
    let answer
    try {
      answer = await Promise.race([
        send(body, {...options, signal: sent.signal}),
        clock.sleep(wait, timer.signal).then(() => {
          throw failure('portal_offline')
        })
      ])
    } catch (error) {
      throw failure(absent.includes(error?.status) ? 'no_record' : 'portal_offline')
    } finally {
      timer.abort()
      sent.abort()
    }
    if (!object(answer)) throw failure('portal_offline')
    return answer
  }

  // A yes of the form of its op, or a refusal as it came, with a code that this file may not know.
  async function op(body, form) {
    const answer = await call(body)
    if (refused(answer) || form(answer)) return answer
    throw failure('portal_offline')
  }

  return {
    async read({workspace}) {
      const answer = await op({op: 'recordRead', workspace}, recorded)
      if (!answer.ok) return answer
      const {epoch, host, statement, tombstones, pending, root} = answer
      return {epoch, host, statement, tombstones, pending, root}
    },
    open: ({workspace, transfer, kind, from, destination}) =>
      op({op: 'recordOpen', workspace, transfer, kind, from, destination: destinationOf(destination)}, done),
    promote: ({workspace, transfer, from, to, destination}) =>
      op({op: 'recordPromote', workspace, transfer, from, to, destination: destinationOf(destination)}, promoted),
    abort: ({workspace, transfer}) => op({op: 'recordAbort', workspace, transfer}, done),
    end: ({workspace, connection}) => op({op: 'recordEnd', workspace, connection}, done),
    applied: ({workspace, ids, epoch}) => op({op: 'recordApplied', workspace, ids, epoch}, done),
    tell: ({workspace, epoch, live, route}) =>
      op(
        {op: 'recordTell', workspace, epoch, live: live.map(({connection, door}) => ({connection, door})), route},
        done
      ),
    async root() {
      let answer
      try {
        answer = await call({op: 'recordRoot'}, {open: true})
      } catch (error) {
        if (error.message === 'no_record') return null
        throw error
      }
      if (!text(answer.root)) throw failure('portal_offline')
      return answer.root
    }
  }
}

// @ts-check
// An unknown program at the local door raises one request to the owner. The record that keeps it holds no right: the
// owner's Allow, Choose or No in hub/connector-setup.js decides.
import {NO_ACCOUNT} from './connections.js'
import {limits} from './engine-contract.js'
import {newId} from './engine-identity.js'

const MOST_NAME = 80

/**
 * @param {{
 *   host: any,
 *   account: string,
 *   constellation: string,
 *   open: () => boolean,
 *   sync: () => Promise<unknown>,
 *   clock: {now: () => number},
 *   random: (bytes: number) => Buffer
 * }} options
 */
export function createRequests({host, account, constellation, open, sync, clock, random}) {
  /** @type {Promise<unknown>} */
  let turn = Promise.resolve()

  /** @param {{channel: any, label: string, name: string | null}} hello */
  async function judge({channel, label, name}) {
    // The loop guard: a run of Luma, or a program that could not be placed, raises nothing.
    if (channel.via !== 'local' || channel.insideRun !== false || !open()) return null
    const earlier = host.parts.access.find(host.view, {...channel, label})
    if (earlier && earlier.base !== 'ended') {
      if (earlier.base !== 'pending' || !earlier.asked) return null
      return earlier.asked.refused ? 'not_allowed' : 'asked'
    }
    // The program chose its name: nothing in it may break a line or hide.
    const program = (name ?? '').replace(/[\p{C}\u2028\u2029]/gu, '').slice(0, MOST_NAME) || label
    const id = newId('conn_', random)
    const record = {
      v: 1,
      id,
      account,
      confirmedBy: NO_ACCOUNT,
      constellation,
      door: 'local',
      device: 'none',
      label,
      reportedName: program,
      scopes: [],
      registryRevision: host.parts.registry.revision,
      grantRevision: 1,
      limits: structuredClone(limits),
      switches: {
        version: 2,
        reasoning_start: 'press',
        task_and_workflow_start: 'press',
        device_action: 'press',
        own_note_save: 'press',
        web_address: 'press'
      },
      approved: null,
      lastUse: null,
      base: 'pending',
      holds: [],
      away: null,
      asked: {program, path: channel.peer?.parent ?? null, at: clock.now(), refused: false}
    }
    const made = await host.change({requester: 'host', change: {op: 'ask', id, record, by: null, confirmed: null}})
    if (!made.ok) return null
    await sync()
    return 'asked'
  }

  return {
    // One at a time, so that two hellos of one label make one request.
    /** @param {{channel: any, label: string, name: string | null}} hello */
    ask(hello) {
      const answer = turn.then(() => judge(hello))
      turn = answer.catch(() => {})
      return answer
    }
  }
}

// @ts-check
// The per-OS proof gates of the connector (Contract 5.7). A result never opens or
// closes anything but the door on Windows: it changes what Luma says.
import {results as shipped} from './connector-gate-results.js'

const gate = (claim, weaker) => Object.freeze({claim, weaker})
export const gates = Object.freeze({
  'press-needs-presence': gate(
    'a press needs the owner, and standing grants',
    'On this computer a press stops only an agent that stays inside its tools.'
  ),
  'peer-observed': gate(
    'a call from inside a run is told apart',
    'A run on this computer can use every local connection.'
  ),
  'local-bearer-not-readable': gate(
    'no other program of the user holds the key of the dashboard',
    'Another program of this user may be able to act as the dashboard.'
  ),
  'socket-private': gate(
    'no other user of the computer reaches the door',
    'Another user of this computer has not been ruled out.'
  ),
  // No weaker sentence: until it passes there is no door on Windows.
  'windows-pipe': gate('the door on Windows', null)
})
export const SYSTEMS = Object.freeze(['macos', 'windows', 'linux'])
export const RESULTS = Object.freeze(['passed', 'failed', 'not run'])

export function createGates({system, results = shipped}) {
  const result = name => {
    const word = Object.hasOwn(gates, name) ? results?.[system]?.[name]?.result : undefined
    return RESULTS.includes(word) ? word : 'not run'
  }
  const passed = name => result(name) === 'passed'
  return {
    result,
    sentences: () =>
      Object.keys(gates)
        .filter(name => gates[name].weaker && !passed(name))
        .map(name => gates[name].weaker),
    standing: () => passed('press-needs-presence'),
    door: () => system === 'macos' || system === 'linux' || (system === 'windows' && passed('windows-pipe'))
  }
}

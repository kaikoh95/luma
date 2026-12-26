// A hub with its relay side, and a portal that stands in for the real one: it remembers what it was asked.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {CloudTasks, seal, site, unseal} from '../../hub/cloud.js'
import {Hub} from '../../hub/core.js'
import {createPeople} from '../../hub/people.js'
import {pairingSecrets} from '../../hub/pairing-code.js'

const hash = text => createHash('sha256').update(text).digest('hex')

export const NOW = 1_800_000_000_000
let asked = 0

/** The test's own clock stands in for Date, so that expiry is a step of the test and not a wait. */
export function peopleWorld(t, dir, {mail = () => ({sent: true})} = {}) {
  if (!t.clock) {
    t.mock.timers.enable({apis: ['Date'], now: NOW})
    t.clock = true
  }
  const sent = [],
    answers = []
  const send = async payload => {
    sent.push(payload)
    if (payload.op === 'sendInvite') return mail(payload)
    if (payload.op === 'result') answers.push(payload.box)
    return {ok: true}
  }
  const hub = new Hub(dir, {hostPlatform: 'macos', execute: async () => ({ok: true})})
  hub.data.assistAccounts ??= []
  const forgotten = [],
    dropped = []
  hub.adapters = {
    notes: {
      forget: async (_hub, account) => forgotten.push(account),
      drop: async (_hub, devices) => dropped.push(...devices),
      localWork: async () => {},
      notebook: () => []
    },
    clipboard: {forget: async () => {}, state: () => ({clips: [], revision: 0, days: 90})}
  }
  hub.data.cloud ??= {
    key: 'k'.repeat(43),
    expires: 253_402_214_400_000,
    machineId: 'a'.repeat(32),
    email: 'owner@example.com',
    proof: 'proof'
  }
  const cloud = new CloudTasks(hub, {goals: {}, schedules: {}, assistance: {}}, send)
  const assistance = {unpaired: () => {}}
  const people = createPeople({hub, cloud, assistance, site})
  cloud.people = people

  // The secrets that the code in a mail stands for, as the portal page derives them.
  const secretsOf = code => pairingSecrets(code)
  const codeOf = email => sent.findLast(one => one.op === 'sendInvite' && one.to === email).code

  // A browser that opens the link and signs in with an address. -> {status, data}, or null where nothing answered.
  async function join(code, email, {name, platform = 'web', now = NOW} = {}) {
    const {pin, code: secret} = secretsOf(code)
    const key = hash(secret)
    const request = '00000000-0000-4000-8000-' + String(++asked).padStart(12, '0')
    const box = seal(
      {op: 'pair', data: {name: 'Browser', platform, capabilities: [], code: secret}, request, at: now},
      key,
      pin,
      'request'
    )
    const before = answers.length
    await cloud.process(
      {id: 't', pinHash: hash(pin), box, ...(email && {email}), ...(name && {name})},
      hub.data.cloud.key
    )
    if (answers.length === before) return null
    const {status, data} = unseal(answers.at(-1), key, pin, 'response')
    return {status, data}
  }

  // The owner's verified web page, paired already. ask() sends one message the whole way over the relay; again
  // repeats the message before it, ID and all.
  async function ownerBrowser() {
    const pin = 'P'.repeat(12),
      token = 't'.repeat(43)
    hub.data.devices.push({
      id: 'owner_web',
      name: 'Page',
      platform: 'web',
      accountId: 'owner',
      capabilities: [],
      cloudPin: pin,
      hash: hash(token),
      expiresAt: '2099-01-01T00:00:00.000Z'
    })
    cloud.workspace.bound = () => true
    let request
    return {
      async ask(op, data, {again = false} = {}) {
        if (!again) request = '00000000-0000-4000-9000-' + String(++asked).padStart(12, '0')
        const before = answers.length
        const box = seal({op, data, request, at: NOW, token}, hash(token), pin, 'request')
        await cloud.process({id: 't', pinHash: hash(pin), box}, hub.data.cloud.key)
        assert.equal(answers.length, before + 1)
        return unseal(answers.at(-1), hash(token), pin, 'response')
      }
    }
  }

  t.after(() => cloud.close())
  return {hub, cloud, people, sent, forgotten, dropped, join, codeOf, ownerBrowser}
}

export const invitation = (email, more = {}) => ({
  op: 'invite',
  email,
  machines: ['mac'],
  level: 'off',
  screen: false,
  ...more
})

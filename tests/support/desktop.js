// A Mac that shares its screen, as hub/assist.js sees it: a hub with one paired web page, and a helper that records
// what it was asked to do. `refuse` is what the helper answers to an input, or a function that gives that answer.
import {clock} from './clock.js'

// 2030-01-01T00:00:00Z
const at = 1893456000000

// time is the clock of a caller that has one of its own.
export function desktop(Assistance, {trusted = true, time = clock({at})} = {}) {
  const world = {time, sent: [], refuse: null, during: null, permitted: true}
  const account = {id: 'owner', role: 'owner'}
  const devices = ['web-1', 'web-2'].map(id => ({
    id,
    accountId: 'owner',
    platform: 'web',
    name: id,
    expiresAt: '2030-01-01T01:00:00.000Z',
    ...(trusted ? {trustAgent: true} : {screenStopped: true})
  }))
  const hub = {
    hostPlatform: 'macos',
    data: {devices, accounts: [account], assistAccounts: ['owner'], profile: {}},
    identity: () => account,
    clipOwner: self => (self === 'mac' ? {} : devices.find(d => d.id === self)),
    device: self => ({name: self, accountName: 'Owner'}),
    allDevices: () => [{id: 'mac', name: 'Test Mac', platform: 'macos'}],
    account: () => account,
    hasAI: () => false,
    save() {}
  }
  const helper = async command => {
    world.sent.push(command)
    if (command.op === 'frame') return {ok: true, image: 'data:image/jpeg;base64,/9j/AAAA'}
    await world.during?.()
    if (world.refuse) return typeof world.refuse === 'function' ? world.refuse() : world.refuse
    return {ok: true}
  }
  const adapter = Object.assign(helper, {
    begin: async () => ({ok: true}),
    checkAccess: async () => world.permitted,
    end() {}
  })
  const assist = new Assistance(hub, adapter, time.now)
  assist.trustEligible = () => true
  Object.assign(world, {
    hub,
    assist,
    // The person on the page asks, and the indicator of the app confirms.
    async connect(self = 'web-1') {
      await assist.handle(self, {op: 'request', target: 'mac'})
      await assist.confirmIndicator(assist.session.id)
    },
    // The owner turns screen access off: no account may ask, and each pairing is stopped.
    revoke() {
      hub.data.assistAccounts = []
      for (const d of hub.data.devices) Object.assign(d, {screenStopped: true})
    },
    // And turns it on again, with full control.
    allow() {
      hub.data.assistAccounts = ['owner']
      for (const d of hub.data.devices) Object.assign(d, {screenStopped: undefined})
    }
  })
  return world
}

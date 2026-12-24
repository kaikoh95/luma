// A hub that holds only what previews, references and local work read, and an ADAPTER of Contract 5.11, 4 over a
// list and a map.
import {join} from 'node:path'
import {baseId} from '../../hub/coordinator.js'

export const note = (id, text, more = {}) => ({
  id,
  text,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...more
})

const far = '2099-01-01T00:00:00.000Z'
const phone = {id: 'phone', name: 'Phone', cloudPin: 'pin', accountId: 'owner', platform: 'web', expiresAt: far}

export function fakeHub(folder, data = {}) {
  const sender = {platform: 'web', cloudPin: 'pin', expiresAt: far}
  return {
    file: join(folder, 'luma.json'),
    data: {
      notes: [],
      devices: [phone],
      cloud: {machineId: 'machine', expires: 4_070_908_800_000},
      profile: {},
      ...data
    },
    saves: 0,
    save() {
      this.saves++
    },
    clipOwner: () => sender,
    identity: () => ({id: 'owner'}),
    devices: () => [{id: baseId, name: 'This computer'}],
    device: () => ({name: 'This computer'}),
    ai: {info: () => ({enabled: true, name: 'Test writer', provider: 'test', local: true})},
    think: async () => ({reply: 'A summary'}),
    withModel: run => run()
  }
}

export function adapter(notes = [], {files = {}, found = () => null} = {}) {
  const texts = new Map()
  return {
    offline: false,
    notes,
    texts,
    calls: [],
    notebook() {
      return Object.freeze([...this.notes])
    },
    async handle(hub, self, data) {
      this.calls.push(data.action)
      const bytes = Buffer.from(files[data.fileId])
      if (data.action === 'transcript') return {text: files[data.revision]}
      return {bytes: bytes.subarray(data.offset).toString('base64url')}
    },
    async aside(hub, id, change) {
      const before = texts.get(id) ?? null,
        after = change(before) ?? null
      if (after === null) texts.delete(id)
      else texts.set(id, after)
      return after
    },
    written: found
  }
}

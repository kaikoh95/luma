// @ts-check
// Contract 4B: the secrets port of a host, in its file form. Each value is sealed under a wrapping key that lies
// beside it with mode 0600.
import {join} from 'node:path'
import {flushFolder} from './engine-tombstones.js'
import {providerStore} from './provider-store.js'

export function hostSecrets({dir}) {
  const store = providerStore(dir, undefined, 'engine')
  const asked = async work => {
    try {
      return await work()
    } catch {
      throw new Error('secrets_locked')
    }
  }
  return {
    get: name =>
      asked(async () => {
        const all = store.all()
        return Object.hasOwn(all, name) ? await store.open(name, all[name]) : null
      }),
    set: (name, value) =>
      asked(async () => {
        const sealed = await store.seal(name, undefined, value)
        // read after the await, so that two writes at once keep both
        store.save({...store.all(), [name]: {sealed}})
        flushFolder(join(dir, 'secrets'))
      })
  }
}

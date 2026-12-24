// @ts-check
// Contract 5.21, THE KEY IN A MOVE AND A BACKUP: the local Universe of a profile as a PACK for a bundle, and a PACK
// written into the profile of a new host. The key goes only into envelopes. It stands in no log, no error and no row.
import {createHash, randomUUID} from 'node:crypto'
import {mkdir, open, readFile, readdir, rename, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {unwrap, wrap} from '../web/workspace-crypto.js'
import {flushFolder} from './engine-tombstones.js'
import {providerStore} from './provider-store.js'
import {chunkSize, derived, isId} from './workspace-import.js'

/**
 * @typedef {{id: string, name: string, size: number, raw: string, pieces: number}} PackFile
 * @typedef {{recipient: string, keyVersion: number, ephemeral: string, box: string}} Envelope
 * @typedef {{scope: string|null, version: string, files: PackFile[], envelopes: Envelope[],
 *   read(file: string, index: number): Promise<Uint8Array>}} Pack
 */

const tries = 3
const graphName = 'graph.json'
const boxName = name => typeof name === 'string' && name.endsWith('.box') && isId(name.slice(0, -4))
const place = workspace => 'universe:' + workspace
const piecesOf = size => Math.ceil(size / chunkSize)
const absent = error => error.code === 'ENOENT'

// The size and the hash of a file, read piece by piece. null: it is not there.
async function measured(path) {
  let handle
  try {
    handle = await open(path, 'r')
  } catch (error) {
    if (absent(error)) return null
    throw error
  }
  try {
    const hash = createHash('sha256'),
      piece = Buffer.alloc(chunkSize)
    let size = 0
    for (;;) {
      const {bytesRead} = await handle.read(piece, 0, chunkSize, size)
      if (!bytesRead) break
      hash.update(piece.subarray(0, bytesRead))
      size += bytesRead
    }
    return {size, raw: hash.digest('hex')}
  } finally {
    await handle.close()
  }
}

async function pieceOf(path, size, index) {
  const handle = await open(path, 'r')
  try {
    const piece = Buffer.alloc(Math.min(chunkSize, size - index * chunkSize))
    await handle.read(piece, 0, piece.length, index * chunkSize)
    return piece
  } finally {
    await handle.close()
  }
}

/**
 * @param {{dir: string, keychain?: Function}} options dir is the folder of the profile, which holds local-universe
 *   and secrets, and not that of the host.
 */
export function createUniverseCarry({dir, keychain}) {
  const folder = join(dir, 'local-universe')
  // Read anew at each call, so that it holds what stands now.
  const vault = () => providerStore(dir, keychain, 'local-universe')

  // One envelope for each recipient. A key that cannot be opened here gives none, and the graph is locked there too.
  async function wrapped(store, saved, workspace, recipients) {
    let key
    try {
      key = Buffer.from((await store.open('local', saved)) ?? '', 'base64url')
    } catch {
      return []
    }
    if (key.length !== 32) return []
    const envelopes = []
    for (const recipient of recipients)
      envelopes.push(await wrap({key, keyVersion: 1, workspace: place(workspace), recipient}))
    return envelopes
  }

  // graph.json once, then its boxes.
  async function packOnce({workspace, recipients}) {
    let graph
    try {
      graph = await readFile(join(folder, graphName))
    } catch (error) {
      if (absent(error)) return null
      throw error
    }
    /** @type {PackFile[]} */
    const files = []
    for (const name of (await readdir(folder)).filter(boxName).sort()) {
      const found = await measured(join(folder, name))
      if (!found) throw Object.assign(new Error('not_found'), {code: 'ENOENT'})
      files.push({id: derived('local-universe', name), name, ...found, pieces: piecesOf(found.size)})
    }
    files.push({
      id: derived('local-universe', graphName),
      name: graphName,
      size: graph.length,
      raw: createHash('sha256').update(graph).digest('hex'),
      pieces: piecesOf(graph.length)
    })
    /** @type {{scope?: string}|null} */
    let saved = null
    const store = vault()
    try {
      saved = store.all().local ?? null
    } catch {}
    return {
      scope: saved?.scope ?? null,
      version: JSON.parse(graph.toString()).version,
      files,
      envelopes: saved ? await wrapped(store, saved, workspace, recipients) : [],
      async read(file, index) {
        const found = files.find(each => each.id === file)
        if (!found) throw new Error('not_found')
        if (found.name === graphName) return graph.subarray(index * chunkSize, (index + 1) * chunkSize)
        return pieceOf(join(folder, found.name), found.size, index)
      }
    }
  }

  // One file of a PACK into the folder, where it does not stand there with its hash already.
  async function put(pack, file) {
    const path = join(folder, file.name)
    const stands = await measured(path)
    if (stands && stands.size === file.size && stands.raw === file.raw) return
    const temp = path + '.' + randomUUID()
    try {
      const handle = await open(temp, 'wx', 0o600)
      const hash = createHash('sha256')
      let size = 0
      try {
        for (let index = 0; index < file.pieces; index++) {
          const bytes = await pack.read(file.id, index)
          hash.update(bytes)
          size += bytes.length
          await handle.write(bytes)
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (size !== file.size || hash.digest('hex') !== file.raw)
        throw Object.assign(new Error('import_differs'), {places: [[file.id, null]]})
      await rename(temp, path)
    } catch (error) {
      await rm(temp, {force: true})
      throw error
    }
  }

  return {
    /**
     * @param {{workspace: string, recipients: string[]}} asked
     * @returns {Promise<Pack|null>} null: no local Universe
     */
    async pack(asked) {
      // A box that went meanwhile: from the beginning.
      for (let count = 1; ; count++) {
        try {
          return await packOnce(asked)
        } catch (error) {
          if (!absent(error) || count >= tries) throw error
        }
      }
    },

    /**
     * @param {{pack: Pack, workspace: string, publicKey: string, privateKey: CryptoKey|Uint8Array}} asked
     * @returns {Promise<{ok: true}|{ok: false, code: 'universe_locked'}>}
     */
    async unpack({pack, workspace, publicKey, privateKey}) {
      // All of it is judged before anything is written.
      const graph = pack.files.find(file => file.name === graphName)
      if (pack.files.some(file => file !== graph && !boxName(file.name))) throw new Error('invalid_input')
      let stands
      try {
        stands = JSON.parse(await readFile(join(folder, graphName), 'utf8')).version
      } catch (error) {
        if (!absent(error)) throw new Error('not_blank')
      }
      if (stands !== undefined && stands !== pack.version) throw new Error('not_blank')
      const store = vault()
      const saved = store.all().local
      if (saved && saved.scope !== pack.scope) throw new Error('not_blank')

      /** @type {Buffer|null} */
      let key = null
      for (const envelope of pack.envelopes) {
        try {
          key = Buffer.from(await unwrap({envelope, workspace: place(workspace), publicKey, privateKey}))
          break
        } catch (error) {
          if (error.message !== 'box_refused') throw error
        }
      }
      const dataKey = key?.toString('base64url')
      if (key && typeof pack.scope !== 'string') throw new Error('invalid_input')
      if (key && saved && (await store.open('local', saved)) !== dataKey) throw new Error('not_blank')

      // Each file by its hash, then the key, graph.json last. A cut run goes on.
      await mkdir(folder, {recursive: true, mode: 0o700})
      for (const file of pack.files) if (file !== graph) await put(pack, file)
      if (key && !saved) {
        const sealed = await store.seal('local', pack.scope, dataKey)
        store.save({local: {scope: pack.scope, sealed, endpoint: pack.scope}})
      }
      if (graph) await put(pack, graph)
      flushFolder(folder)
      return key ? {ok: true} : {ok: false, code: 'universe_locked'}
    }
  }
}

// @ts-check
// Contract 5.21, THE SEALED NAMES: the names of the Universes of a linked graph, sealed under the key of the graph
// for one version of it, so that a list can show them without opening the graph. Nobody writes the column yet.
import {openUniverseBytes, sealUniverseBytes, universeDecode, universeEncode} from './universe-crypto.js'

/**
 * @param {CryptoKey} key
 * @param {string} version
 * @param {{id: string, name: string}[]} names
 * @returns {Promise<string>}
 */
export async function sealNames(key, version, names) {
  const plain = JSON.stringify(names.map(({id, name}) => ({id, name})))
  return universeEncode(await sealUniverseBytes(key, 'names', version, new TextEncoder().encode(plain)))
}

/**
 * Null where there are no names, or where they were sealed for another version or under another key.
 * @param {CryptoKey} key
 * @param {string} version
 * @param {string | null | undefined} sealed
 * @returns {Promise<{id: string, name: string}[] | null>}
 */
export async function openNames(key, version, sealed) {
  try {
    const bytes = await openUniverseBytes(key, 'names', version, universeDecode(sealed))
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

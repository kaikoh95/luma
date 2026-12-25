// @ts-check
// The one native library that Node loads for the direct line, as npm publishes it (node-datachannel 0.33.7). It is
// read from its fixed place in this install alone, and loaded only when its SHA-256 is the pinned one.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

export const pinned = {
  arm64: 'b90522e3211f9d8152a906a0a86638d26c5b7ea6d29d03760ac3532dc081d42c',
  x64: 'd755503846c945fd17a4408199b456a2e568ac78acf51e86ac3b3d352e528e6a'
}

/** @param {{arch?: string, read?: (file: string) => Promise<Buffer>, load?: (file: string) => any}} [options] */
export async function directLibrary({
  arch = process.arch,
  read = readFile,
  load = createRequire(import.meta.url)
} = {}) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('No direct line library for this computer.')
  const file = fileURLToPath(
    new URL(`../node_modules/@node-datachannel/darwin-${arch}/node_datachannel.node`, import.meta.url)
  )
  const found = createHash('sha256')
    .update(await read(file))
    .digest('hex')
  if (found !== pinned[arch]) throw new Error('The direct line library is not the pinned one.')
  return load(file)
}

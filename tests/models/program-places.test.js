// hub/program-places.js: a program is found by its file. The file system is a table in memory.
import assert from 'node:assert/strict'
import test from 'node:test'
import {findFile} from '../../hub/program-places.js'

const bundle = '/home/p/.local/share/claude/versions/bundles/9.0.0@a1/claude.app/Contents/MacOS/claude'

// The launcher in ~/.local/bin leads to the bundle. Every folder is the person's, and `modes` changes one.
function system(modes = {}) {
  const missing = () => Promise.reject(Object.assign(new Error('missing'), {code: 'ENOENT'}))
  const fs = {
    realpath: async path => (path === '/home/p/.local/bin/claude' || path === bundle ? bundle : missing()),
    access: async () => {},
    stat: async path => ({
      isFile: () => path === bundle,
      isDirectory: () => path !== bundle,
      mode: path === bundle ? 0o100755n : (modes[path] ?? 0o40755),
      uid: 501,
      gid: 20,
      dev: 1n,
      ino: 2n,
      size: 3n,
      ctimeNs: 4n,
      mtimeNs: 5n
    }),
    readdir: missing,
    readFile: missing
  }
  return {platform: 'darwin', home: '/home/p', uid: 501, gid: 20, fs: /** @type {any} */ (fs)}
}

test('a program in the folder of an app bundle is found', async () => {
  const found = await findFile('claude', system())
  assert.deepEqual([found?.file, found?.note], [bundle, null])
})

test('a program that another account can change is found, with its note', async () => {
  const found = await findFile('claude', system({'/home/p/.local/share/claude': 0o40777}))
  assert.deepEqual([found?.file, found?.note], [bundle, 'changeable'])
})

// Contract 6.3, THE LISTS: no file of hub/, web/ and site/ without a user, and no import of a file that is gone.
import assert from 'node:assert/strict'
import {existsSync, readdirSync, readFileSync} from 'node:fs'
import {dirname, join, relative, resolve} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {builtFiles, entryFiles} from '../support/entry-files.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const there = file => existsSync(join(root, file))

// A waiting list whose file is not there counts as empty: the piece that empties a list deletes it.
async function list(file, name) {
  if (!existsSync(new URL(`../support/${file}`, import.meta.url))) return {}
  return (await import(`../support/${file}`))[name] ?? {}
}

function filesOf(folder) {
  return readdirSync(join(root, folder), {withFileTypes: true}).flatMap(entry => {
    if (entry.name === 'node_modules') return []
    const file = join(folder, entry.name)
    if (entry.isDirectory()) return filesOf(file)
    return /\.(js|mjs|html)$/.test(entry.name) ? [file] : []
  })
}

// The portal serves the files of these folders at one root, and the hub those of web/.
const pageRoots = ['web', 'site/public', 'site/client']

// What a file names: {imports} are its import statements and the scripts of a page, {named} every other path of a
// script in a string, which counts where the file is there (a file that is loaded through a function).
function namesOf(file) {
  const text = readFileSync(join(root, file), 'utf8')
  const folder = dirname(file)
  const page = pageRoots.includes(folder)
  const target = spec => {
    const path = spec.split(/[?#]/)[0]
    const own = path.startsWith('/') ? null : relative(root, resolve(root, folder, path))
    if (!page || (own && there(own))) return own
    const name = own ? relative(folder, own) : path.slice(1)
    return pageRoots.map(at => join(at, name)).find(there) ?? join(folder, name)
  }
  const local = spec => /^\.{0,2}\//.test(spec)
  const found = pattern => [...text.matchAll(pattern)].map(match => match[1]).filter(local)
  if (file.endsWith('.html'))
    return {imports: found(/<script[^>]*\ssrc="([^"]+)"/g).map(spec => target(spec)), named: []}
  return {
    imports: [
      ...found(/(?:^|[\s;}])(?:import|export)\s*(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]/g),
      ...found(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)
    ].map(target),
    named: found(/['"](\.{1,2}\/[\w./-]+\.js)['"]/g).map(target)
  }
}

test('every import of hub/, web/ and site/ points at a file that is there, and every file is reached from an entry file or stands in exactly one of the three lists', async () => {
  const notYetCalled = await list('not-yet-called.js', 'notYetCalled')
  const notYetThere = await list('not-yet-called.js', 'notYetThere')
  const orphansHub = await list('orphans-hub.js', 'orphansHub')
  const orphansPages = await list('orphans-pages.js', 'orphansPages')
  const waiting = [notYetCalled, orphansHub, orphansPages].flatMap(Object.keys)

  const files = ['hub', 'web', 'site'].flatMap(filesOf)
  const edges = new Map()
  const gone = []
  for (const file of files) {
    const {imports, named} = namesOf(file)
    // A type that a comment imports stands in a .d.ts beside the name.
    const real = imports.filter(to => to && !there(to.replace(/\.js$/, '.d.ts')))
    for (const to of real)
      if (!there(to) && !builtFiles.includes(to) && !Object.hasOwn(notYetThere, to)) gone.push(`${file} -> ${to}`)
    edges.set(file, [...real, ...named.filter(to => to && there(to))])
  }
  assert.deepEqual(gone, [], 'an import of a file that is not there')

  const reach = starts => {
    const seen = new Set()
    const walk = file => {
      if (seen.has(file) || !edges.has(file)) return
      seen.add(file)
      edges.get(file).forEach(walk)
    }
    starts.forEach(walk)
    return seen
  }
  const used = reach(entryFiles)
  // What a waiting file imports waits with it.
  const kept = reach([...entryFiles, ...Object.keys(notYetCalled)])

  assert.deepEqual(
    [...entryFiles, ...waiting].filter(file => !there(file)),
    [],
    'a line of a list names a file that is gone'
  )
  assert.deepEqual(
    waiting.filter((file, n) => waiting.indexOf(file) !== n || entryFiles.includes(file)),
    [],
    'a file stands in more than one list'
  )
  assert.deepEqual(
    waiting.filter(file => used.has(file)),
    [],
    'a file of a waiting list is reached from an entry file: its line goes'
  )
  assert.deepEqual(
    files.filter(file => !kept.has(file) && !waiting.includes(file)),
    [],
    'a file without a user stands in no list'
  )
})

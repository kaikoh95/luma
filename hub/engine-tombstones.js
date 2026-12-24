// Contract 4B: every ended connection, outside the store, its copies and its backups. One JSON line each. A
// tombstone is written before the journal says ended. An absent file is made here: only openRecord knows whether a
// host has had one, and it raises tombstones_missing.
import {closeSync, fstatSync, fsyncSync, openSync, readFileSync, truncateSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'

// A new or renamed file lasts through a power cut only once its folder is flushed. A system that cannot do that is
// passed over.
export function flushFolder(folder) {
  let fd
  try {
    fd = openSync(folder, 'r')
    fsyncSync(fd)
  } catch {
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const named = connection => typeof connection === 'string' && connection !== ''

function read(line) {
  let value
  try {
    value = JSON.parse(line)
  } catch {}
  if (!named(value?.connection)) throw new Error('tombstones_damaged')
  return value.connection
}

export function openTombstones({file}) {
  let bytes
  try {
    bytes = readFileSync(file)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  // what follows the last newline is a line that was cut, and add never returned for it
  const size = bytes ? bytes.lastIndexOf(10) + 1 : 0
  const known = new Set(
    size
      ? bytes
          .toString('utf8', 0, size - 1)
          .split('\n')
          .map(read)
      : []
  )
  // every write is an append, so a second handle on the file cannot write over a line
  let fd = openSync(file, 'a+', 0o600)
  if (!bytes) {
    fsyncSync(fd)
    flushFolder(dirname(file))
  } else if (size < bytes.length) {
    truncateSync(file, size)
    fsyncSync(fd)
  }
  return {
    has: connection => known.has(connection),
    list: () => [...known],
    add(connections) {
      if (!connections.every(named)) throw new TypeError('A tombstone needs a connection ID.')
      const fresh = [...new Set(connections)].filter(connection => !known.has(connection))
      if (!fresh.length) return
      const data = Buffer.from(fresh.map(connection => JSON.stringify({connection}) + '\n').join(''))
      const before = fstatSync(fd).size
      try {
        writeFileSync(fd, data)
        fsyncSync(fd)
      } catch (error) {
        // half a line would become a damaged middle line at the next add
        try {
          truncateSync(file, before)
        } catch {}
        throw error
      }
      for (const connection of fresh) known.add(connection)
    },
    close() {
      if (fd !== null) closeSync(fd)
      fd = null
    }
  }
}

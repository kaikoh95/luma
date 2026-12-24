// @ts-check
// Contract M: the one way back from a provider inside a run. A capability lives in this closure and nowhere else, so
// it can reach no entry, log or result, and a restart ends every one of them. It is made for one launch and closes with
// it: a process that holds it longer is nobody, whatever else of its run goes on.
export function createBridge({random}) {
  const open = new Map() // capability -> {run, launch, epoch, connection, machine, peer: null until first presented}
  const watchers = new Set()
  // A watcher that fails changes nothing of the engine.
  const tell = () => {
    for (const watcher of watchers)
      try {
        watcher()
      } catch {}
  }

  return {
    open({run, launch, epoch, connection, machine = null}) {
      const capability = random(32).toString('base64url')
      open.set(capability, {run, launch, epoch, connection, machine, peer: null})
      tell()
      return {capability}
    },
    // Whether a run goes on that may come back.
    any: () => open.size > 0,
    // Told after a capability was opened or closed. Answers the way to stop being told.
    watch(/** @type {() => void} */ watcher) {
      watchers.add(watcher)
      return () => {
        watchers.delete(watcher)
      }
    },
    find(capability, peer) {
      const held = open.get(capability)
      // A peer that could not be placed (null) could not be told from the next one, so it binds nothing.
      if (held && peer) held.peer ??= {pid: peer.pid, path: peer.path}
      return held && peer && held.peer.pid === peer.pid && held.peer.path === peer.path
        ? {ok: true, run: held.run, launch: held.launch}
        : {ok: false, code: 'not_connected', at: null, entries: []}
    },
    // which is one of {launch}, {run}, {connection}, {machine} or {epoch}. {epoch} is the new one: what was issued
    // before it ends.
    close(which, reason) {
      const closes =
        'launch' in which
          ? held => held.launch === which.launch
          : 'run' in which
            ? held => held.run === which.run
            : 'connection' in which
              ? held => held.connection === which.connection
              : 'machine' in which
                ? held => held.machine === which.machine
                : held => held.epoch < which.epoch
      const runs = new Set()
      for (const [capability, held] of open)
        if (closes(held)) {
          open.delete(capability)
          runs.add(held.run)
        }
      if (runs.size) tell()
      return [...runs]
    }
  }
}

// Contract 5.6, part 2: the store of jobs. A job is one change while its proofs are collected. No proof is ever a field of
// an input: only this store says which are there, and it calls commit once, when none is missing. It logs nothing.

const lifetime = 300000,
  answeredFor = 600000,
  mostOpen = 8
const failure = code => Object.assign(new Error('The job was not opened.'), {code, status: 409})
// An app job always takes the press of its owner, because owner:true rests on it. A portal job can give no press.
const needsFit = (need, surface) =>
  surface === 'app'
    ? need.includes('os') && need.every(proof => proof === 'os' || proof === 'challenge')
    : surface === 'portal' && need.length === 1 && need[0] === 'challenge'

export function createProofs({challenges, clock, random}) {
  const jobs = new Map()
  let opening = 0,
    closed = false

  function end(job, state, code, value = null) {
    if (job.state !== 'open') return
    Object.assign(job, {state, code, value, endedAt: clock.now()})
    job.over.abort()
    job.challenge?.cancel()
  }
  // The timers do this too. A call that comes before a late timer must not find the job still open.
  function sweep() {
    for (const job of jobs.values()) {
      if (job.state === 'open' && !job.committing && clock.now() >= job.expires) end(job, 'expired', 'expired')
      if (job.state !== 'open' && clock.now() - job.endedAt >= answeredFor) jobs.delete(job.id)
    }
  }
  const find = id => {
    sweep()
    return jobs.get(id)
  }
  const stillOpen = id => {
    const job = find(id)
    return job?.state === 'open' ? job : null
  }

  const approveOf = job => (job.challenge ? {code: job.challenge.code, url: job.challenge.url} : null)
  function stateOf(job) {
    const open = job.state === 'open'
    return {
      id: job.id,
      kind: job.kind,
      state: job.state,
      waits: open ? job.need.filter(proof => !job.has.has(proof)) : [],
      code: job.code,
      approve: open ? approveOf(job) : null,
      expires: job.expires,
      value: job.value
    }
  }

  function commitWhenWhole(job) {
    if (job.state !== 'open' || job.committing || job.need.some(proof => !job.has.has(proof))) return
    job.committing = true
    const passport = job.has.has('challenge')
    const proved = {
      surface: job.surface,
      owner: true,
      passport,
      proofClass: job.surface === 'app' ? 'os-prompt' : 'passport-session',
      signedInAt: passport ? job.signedInAt : null
    }
    Promise.resolve()
      .then(() => job.commit(proved))
      .then(
        result => (result?.ok ? end(job, 'done', null, result.value) : end(job, 'refused', result?.code ?? 'busy')),
        () => end(job, 'refused', 'busy')
      )
  }

  async function open(spec, surface) {
    sweep()
    if (closed) throw failure('busy')
    // Copied now: what both proofs are bound to is what was shown, whatever the caller changes afterwards.
    const {kind, title, label, yes, digest, connection, revision, commit} = spec
    const lines = spec.lines.map(line => ({label: line.label, text: line.text})),
      need = [...spec.need]
    if (!needsFit(need, surface)) throw failure('invalid_input')
    const same = job =>
      job.state === 'open' && job.kind === kind && job.connection === connection && job.digest === digest
    if ([...jobs.values()].filter(job => job.state === 'open' && !same(job)).length + opening >= mostOpen)
      throw failure('limit_reached')
    let challenge = null
    opening++
    try {
      if (need.includes('challenge'))
        challenge = await challenges.open({kind, grant: digest, connection, revision, label, lines})
    } catch (error) {
      throw failure(error.code)
    } finally {
      opening--
    }
    if (closed) {
      challenge?.cancel()
      throw failure('busy')
    }
    for (const job of jobs.values()) if (same(job) && !job.committing) end(job, 'cancelled', 'cancelled')
    const job = {
      id: 'press_' + random(16).toString('base64url'),
      kind,
      title,
      label,
      yes,
      lines,
      digest,
      connection,
      revision,
      need,
      surface,
      commit,
      challenge,
      expires: challenge?.expires ?? clock.now() + lifetime,
      state: 'open',
      code: null,
      value: null,
      has: new Set(),
      signedInAt: null,
      committing: false,
      endedAt: null,
      over: new AbortController()
    }
    jobs.set(job.id, job)
    void clock.sleep(job.expires - clock.now(), job.over.signal).then(() => {
      if (!job.over.signal.aborted && !job.committing) end(job, 'expired', 'expired')
    })
    challenge?.done.then(
      proof => {
        if (!stillOpen(job.id)) return
        job.has.add('challenge')
        job.signedInAt = proof.signedInAt
        commitWhenWhole(job)
      },
      ({code}) => end(job, code === 'expired' || code === 'cancelled' ? code : 'refused', code)
    )
    return stateOf(job)
  }

  return {
    open,
    card(id) {
      const job = stillOpen(id)
      if (!job || job.surface !== 'app') return null
      return {
        handoff: job.id,
        digest: job.digest,
        title: job.title,
        label: job.label,
        lines: job.lines.map(line => ({...line})),
        files: [],
        yes: job.yes,
        approve: approveOf(job)?.url ?? null
      }
    },
    // The OS proof. It counts once, only for an open job of the app and only for the digest that was shown.
    yes({handoff, digest}) {
      const job = stillOpen(handoff)
      if (!job || job.surface !== 'app' || job.has.has('os') || digest !== job.digest) return false
      job.has.add('os')
      commitWhenWhole(job)
      return true
    },
    state(id) {
      const job = find(id)
      return job ? stateOf(job) : null
    },
    // A commit that has begun cannot be taken back, so its job is left to end with what it answers.
    cancel(id) {
      const job = find(id)
      if (!job) return null
      if (!job.committing) end(job, 'cancelled', 'cancelled')
      return stateOf(job)
    },
    close() {
      closed = true
      for (const job of jobs.values()) if (!job.committing) end(job, 'cancelled', 'cancelled')
    }
  }
}

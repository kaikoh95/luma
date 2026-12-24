import assert from 'node:assert/strict';
import test from 'node:test';
import { createExecutor } from '../hub/engine-executor.js';

// Plain data, copied from the contract. No other file of the step is imported.
const limits = { clockSkewMs: 60000, lostContactMs: 35000, pollMs: 1000 };
const T0 = 1_800_000_000_000;
const MACHINE = 'machine-1';

const copy = value => structuredClone(value);

function memoryStore() {
  const entries = [];
  const tables = new Map();
  let writer = false;
  let appends = 0;
  let fault = null;
  let held = false;
  const apply = added => {
    entries.push(...copy(added.entries));
    for (const { table, id, value } of added.changes) {
      if (!tables.has(table)) tables.set(table, new Map());
      if (value === null) tables.get(table).delete(id);
      else tables.get(table).set(id, copy(value));
    }
  };
  return {
    open() {
      if (writer || held) throw new Error('writer_held');
      writer = true;
      return { entries: copy(entries), tables: Object.fromEntries([...tables].map(([name, rows]) => [name, copy(rows)])) };
    },
    async append(added) {
      assert.equal(writer, true, 'append on a closed store');
      appends += 1;
      const hit = fault && fault.at === appends ? fault : null;
      if (hit?.when === 'before') throw new Error('fault');
      apply(added);
      if (hit) throw new Error('fault');
      return { seq: entries.length };
    },
    close() { writer = false; },
    // Another writer has the store: it cannot be opened until that one lets go.
    hold(next) { held = next; },
    fault(next) { fault = next && { ...next, at: appends + next.at }; },
    appends: () => appends,
    text: () => JSON.stringify([entries, [...tables].map(([name, rows]) => [name, [...rows]])])
  };
}

function fakeClock(start = T0) {
  let now = start;
  const sleepers = new Set();
  return {
    now: () => now,
    sleep(ms, signal) {
      return new Promise((resolve, reject) => {
        const sleeper = { at: now + ms, resolve };
        sleepers.add(sleeper);
        signal?.addEventListener('abort', () => { sleepers.delete(sleeper); reject(new Error('aborted')); });
      });
    },
    async advance(ms) {
      now += ms;
      for (const sleeper of [...sleepers]) if (sleeper.at <= now) { sleepers.delete(sleeper); sleeper.resolve(); }
      await settle();
    }
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

// The effects and launches are counted here, by the test, and never by the executor.
function world({ skew = 0, epoch = 4 } = {}) {
  const w = {
    store: memoryStore(),
    clock: fakeClock(T0 + skew),
    epoch,
    effects: [],
    starts: [],
    stops: 0,
    answers: [],
    consented: true,
    installed: true,
    revision: 'r1',
    modes: ['default'],
    seen: { outcome: 'done', proof: 'read_back', revision: 2, evidence: { kind: 'revision', ref: 'note-1', sha: 'a'.repeat(64) }, data: [] }
  };
  w.perform = async command => { w.effects.push(command.operation); return copy(w.seen); };
  w.provider = {
    consented: () => w.consented,
    installed: () => (w.installed ? { ok: true, reason: null } : { ok: false, reason: 'missing' }),
    revision: () => w.revision,
    modes: () => w.modes,
    start(launch, { emit, signal, capability }) {
      w.starts.push({ launch: copy(launch), capability, signal });
      w.emit = emit;
      return { stop() { w.stops += 1; }, answer(answer) { w.answers.push(copy(answer)); } };
    }
  };
  w.boot = () => {
    // The old process is gone: nothing of it may write again.
    w.emit = undefined;
    w.store.close();
    w.executor = createExecutor({
      machine: MACHINE, store: w.store, clock: w.clock, limits,
      perform: (command, port) => w.perform(command, port), provider: w.provider, ready: w.ready,
      authority: { epoch: () => w.epoch, may: w.may }
    });
    return w.executor;
  };
  w.boot();
  return w;
}

const ref = { kind: 'coordinator', id: 'none', account: 'owner', machine: MACHINE, grant: 'none', origin: 'none' };

const command = (over = {}) => ({
  v: 1, operation: 'op-1', run: 'run-1', step: 0, action: 'device.open', version: 1,
  target: { kind: 'machine', id: MACHINE, revision: null }, digest: 'digest-1', input: { url: 'x' },
  requester: ref, actor: ref, workspace: 'ws', base: null, policy: { via: 'app' }, epoch: 4,
  deadline: T0 + 1000, receiptId: 'receipt-1', attempt: 1, needsApprover: false, approver: null, ...over
});

const launch = (over = {}) => ({
  v: 1, operation: 'launch-1', run: 'run-1', step: 0, machine: MACHINE, provider: 'provider-1', connection: 'route-connection',
  action: 'tasks.run', version: 1, target: { kind: 'machine', id: MACHINE, revision: null }, digest: 'digest-1',
  requester: ref, actor: ref, workspace: 'ws', goal: 'goal', continuity: null, inputs: [], model: 'model', effort: null,
  mode: 'default', permission: 'default', routeRevision: 'r1',
  budget: { calls: 8, wallMs: 600000, outputBytes: 262144, hold: 'soft' }, epoch: 4, deadline: T0 + 600000,
  lostContactMs: 35000, needsApprover: false, approver: null, bridge: 'none', resultTo: { chat: 'chat-1', turn: null }, ...over
});

const approver = { kind: 'coordinator', id: 'none', surface: 'app', proofClass: 'os-prompt', card: 'hand_1', digest: 'card-digest', at: T0 };
const report = { type: 'report', text: 'the report text', outcome: 'reported', files: [{ name: 'a.txt', bytes: 3, sha: 'b'.repeat(64) }] };
const prompt = { type: 'prompt', prompt: 'p1', text: 'may I', choices: [{ id: 'y', label: 'yes' }], expires: T0 + 5000 };
const send = (w, one = launch(), capability = null) => w.executor.launch({ launch: one, capability });

test('a repeat returns the stored receipt', async () => {
  const w = world();
  const first = await w.executor.do(command());
  assert.equal(first.ok, true);
  assert.deepEqual(await w.executor.do(command()), first);
  await w.clock.advance(10_000_000);
  w.boot();
  assert.deepEqual(await w.executor.do(command()), first);
  assert.deepEqual(w.effects, ['op-1']);
});

test('a second delivery while the effect runs is in hand', async () => {
  const w = world();
  let finish;
  w.perform = command => { w.effects.push(command.operation); return new Promise(resolve => { finish = resolve; }); };
  const first = w.executor.do(command());
  const second = await w.executor.do(command());
  assert.deepEqual(second, { ok: true, state: 'in-hand' });
  assert.equal((await w.executor.lookup({ operation: 'op-1' })).found, 'running');
  finish(copy(w.seen));
  assert.equal((await first).ok, true);
  assert.equal(w.effects.length, 1);
});

test('the same ID with another digest is refused', async () => {
  const w = world();
  await w.executor.do(command());
  assert.deepEqual(await w.executor.do(command({ digest: 'digest-2' })), { ok: false, code: 'key_reused' });
  await send(w);
  assert.deepEqual(await send(w, launch({ digest: 'digest-2' })), { ok: false, code: 'key_reused' });
  assert.equal(w.effects.length, 1);
  assert.equal(w.starts.length, 1);
});

test('a command without one bound value is refused', async () => {
  const w = world();
  const nullable = new Set(['base', 'approver']);
  for (const field of Object.keys(command())) {
    const missing = command();
    delete missing[field];
    assert.deepEqual(await w.executor.do(missing), { ok: false, code: 'invalid_input' }, `absent ${field}`);
    assert.deepEqual(await w.executor.do(command({ [field]: undefined })), { ok: false, code: 'invalid_input' }, `undefined ${field}`);
    if (!nullable.has(field)) assert.deepEqual(await w.executor.do(command({ [field]: null })), { ok: false, code: 'invalid_input' }, `null ${field}`);
  }
  assert.equal(w.effects.length, 0);
  assert.equal(w.store.appends(), 0);
  const byTextId = command({ textId: 'text-1' });
  delete byTextId.input;
  assert.equal((await w.executor.do(byTextId)).ok, true);
});

test('an old epoch, a passed deadline and a missing approver are refused before the effect', async () => {
  const w = world();
  assert.deepEqual(await w.executor.do(command({ epoch: 3 })), { ok: false, code: 'coordinator_offline' });
  assert.deepEqual(await w.executor.do(command({ deadline: T0 - 60001 })), { ok: false, code: 'expired' });
  assert.deepEqual(await w.executor.do(command({ needsApprover: true })), { ok: false, code: 'needs_person' });
  assert.equal(w.effects.length, 0);
  assert.equal(w.store.appends(), 0);
  const approved = await w.executor.do(command({ needsApprover: true, approver }));
  assert.deepEqual(approved.receipt.approver, approver);
  assert.equal(w.effects.length, 1);
});

test('clocks 60 seconds apart agree, and a wider gap refuses', async () => {
  for (const [skew, ok] of [[-60000, true], [60000, true], [60001, false]]) {
    const w = world({ skew });
    const reply = await w.executor.do(command({ deadline: T0 }));
    assert.equal(reply.ok, ok, `skew ${skew}`);
    if (!ok) assert.equal(reply.code, 'expired');
    assert.equal(w.effects.length, ok ? 1 : 0);
  }
});

test('a withdrawn operation never runs, also when it arrives late', async () => {
  const w = world();
  assert.deepEqual(await w.executor.withdraw({ operation: 'op-1' }), { ok: true, state: 'withdrawn' });
  assert.deepEqual(await w.executor.withdraw({ operation: 'launch-1' }), { ok: true, state: 'withdrawn' });
  w.boot();
  assert.deepEqual(await w.executor.withdraw({ operation: 'op-1' }), { ok: true, state: 'withdrawn' });
  assert.deepEqual(await w.executor.do(command()), { ok: false, code: 'expired' });
  assert.deepEqual(await send(w), { ok: false, code: 'expired' });
  assert.equal(w.effects.length, 0);
  assert.equal(w.starts.length, 0);
  await w.executor.do(command({ operation: 'op-2' }));
  assert.deepEqual(await w.executor.withdraw({ operation: 'op-2' }), { ok: true, state: 'too-late' });
});

test('a crash after the reservation leaves it unknown and never runs it again', async () => {
  const w = world();
  w.perform = command => { w.effects.push(command.operation); return new Promise(() => {}); };
  w.executor.do(command());
  await settle();
  w.boot();
  assert.deepEqual(await w.executor.do(command()), { ok: false, code: 'unknown_outcome' });
  assert.deepEqual(await w.executor.lookup({ operation: 'op-1' }), { ok: true, found: 'reserved', value: null });
  assert.deepEqual(await w.executor.withdraw({ operation: 'op-1' }), { ok: true, state: 'too-late' });
  assert.equal(w.effects.length, 1);
});

test('an effect that throws is unknown and is not run again', async () => {
  const w = world();
  w.perform = async command => { w.effects.push(command.operation); throw new Error('lost'); };
  assert.deepEqual(await w.executor.do(command()), { ok: false, code: 'unknown_outcome' });
  assert.deepEqual(await w.executor.do(command()), { ok: false, code: 'unknown_outcome' });
  assert.equal(w.effects.length, 1);
});

test('the output is kept until it is acknowledged', async () => {
  const w = world();
  await send(w);
  await w.emit({ type: 'progress', text: 'half way' });
  await w.emit({ type: 'usage', input: 10, output: 5, cached: 0, source: 'provider' });
  await w.emit(report);
  w.boot();
  const kept = await w.executor.lookup({ operation: 'launch-1' });
  assert.equal(kept.found, 'report');
  assert.deepEqual(kept.value, {
    text: 'the report text', outcome: 'reported', files: report.files,
    usage: { input: 10, output: 5, cached: 0, source: 'provider' }, at: T0
  });
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).events.length, 3);
  assert.deepEqual(await w.executor.acknowledge({ operation: 'launch-1' }), { ok: true });
  assert.doesNotMatch(w.store.text(), /the report text|half way/);
  w.boot();
  assert.deepEqual(await w.executor.lookup({ operation: 'launch-1' }), { ok: true, found: 'reserved', value: null });
  assert.deepEqual(await w.executor.poll({ operation: 'launch-1', after: 0 }), { ok: true, state: 'ended', events: [] });
  assert.deepEqual(await send(w), { ok: true, state: 'known' });
  assert.equal(w.starts.length, 1);
});

test('an acknowledgement of a run that has not ended drops nothing', async () => {
  const w = world();
  await send(w);
  await w.emit({ type: 'progress', text: 'half way' });
  await w.executor.acknowledge({ operation: 'launch-1' });
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).events.length, 1);
});

test('a receipt claims no more than was seen', async () => {
  const w = world();
  w.seen = { outcome: 'done', proof: 'dispatched', revision: null, evidence: null, data: [] };
  const { receipt } = await w.executor.do(command());
  assert.deepEqual(receipt, {
    v: 1, id: 'receipt-1', operation: 'op-1', action: 'device.open', version: 1, target: command().target, digest: 'digest-1',
    run: 'run-1', step: 0, epoch: 4, executor: { kind: 'machine', machine: MACHINE }, attempt: 1, outcome: 'done',
    proof: 'dispatched', revision: null, evidence: null, approver: null, requester: ref, at: T0
  });
  w.seen = {};
  assert.deepEqual(await w.executor.do(command({ operation: 'op-2' })), { ok: false, code: 'unknown_outcome' });
  assert.equal((await w.executor.lookup({ operation: 'op-2' })).found, 'reserved');
});

test('a dropped result and a second delivery give one launch, also after a restart of the machine', async () => {
  const w = world();
  assert.deepEqual(await send(w), { ok: true, state: 'started' });
  await w.emit(report);
  assert.deepEqual(await send(w), { ok: true, state: 'known' });
  w.boot();
  assert.deepEqual(await send(w), { ok: true, state: 'known' });
  assert.equal((await w.executor.lookup({ operation: 'launch-1' })).value.text, 'the report text');
  assert.equal(w.starts.length, 1);
});

test('two deliveries at once give one launch', async () => {
  const w = world();
  const replies = await Promise.all([send(w), send(w)]);
  assert.deepEqual(replies.map(reply => reply.state).sort(), ['known', 'started']);
  assert.equal(w.starts.length, 1);
});

test('a machine that kept no output answers so and launches nothing', async () => {
  const w = world();
  await send(w);
  assert.equal((await w.executor.lookup({ operation: 'launch-1' })).found, 'running');
  w.boot();
  assert.deepEqual(await w.executor.lookup({ operation: 'launch-1' }), { ok: true, found: 'reserved', value: null });
  assert.deepEqual(await w.executor.poll({ operation: 'launch-1', after: 0 }), { ok: true, state: 'reserved', events: [] });
  assert.deepEqual(await send(w), { ok: true, state: 'known' });
  assert.equal(w.starts.length, 1);
});

test('a lookup says none only for what the machine never reserved or has withdrawn', async () => {
  const w = world();
  const none = { ok: true, found: 'none', value: null };
  assert.deepEqual(await w.executor.lookup({ operation: 'op-1' }), none);
  await w.executor.withdraw({ operation: 'op-1' });
  assert.deepEqual(await w.executor.lookup({ operation: 'op-1' }), none);
  const done = await w.executor.do(command({ operation: 'op-2' }));
  assert.deepEqual(await w.executor.lookup({ operation: 'op-2' }), { ok: true, found: 'receipt', value: done.receipt });
  await send(w);
  await w.emit(report);
  await w.executor.acknowledge({ operation: 'launch-1' });
  assert.equal((await w.executor.lookup({ operation: 'launch-1' })).found, 'reserved');
  assert.equal(w.starts.length, 1);
});

test('a stop at every write gives one launch or none', async () => {
  const journey = async w => {
    const steps = [
      () => send(w),
      () => w.emit?.(prompt),
      () => w.executor.answer({ operation: 'launch-1', prompt: 'p1', decision: 'approve', choice: null, expired: false }),
      () => w.executor.stop({ operation: 'launch-1' }),
      () => w.emit?.(report),
      () => w.executor.acknowledge({ operation: 'launch-1' })
    ];
    for (const step of steps) await Promise.resolve(step()).catch(() => {});
  };
  const clean = world();
  await journey(clean);
  const writes = clean.store.appends();
  assert.ok(writes >= 5, `${writes} writes`);
  for (const when of ['before', 'after']) for (let at = 1; at <= writes; at += 1) {
    const w = world();
    w.store.fault({ at, when });
    await journey(w);
    w.boot();
    await journey(w);
    const where = `${when} write ${at}`;
    assert.ok(w.starts.length <= 1, `${w.starts.length} launches, stopped ${where}`);
    assert.ok(w.answers.length <= 1, `${w.answers.length} answers, stopped ${where}`);
    // Only a reservation that reached the store may be left without a launch.
    if (at === 1 && when === 'before') assert.equal(w.starts.length, 1, where);
    if (at === 1 && when === 'after') assert.equal(w.starts.length, 0, where);
  }
});

test('a stop at every write gives one effect or none', async () => {
  for (const when of ['before', 'after']) for (const at of [1, 2]) {
    const w = world();
    w.store.fault({ at, when });
    await w.executor.do(command()).catch(() => {});
    w.boot();
    await w.executor.do(command());
    assert.ok(w.effects.length <= 1, `${w.effects.length} effects, stopped ${when} write ${at}`);
  }
});

test('a prompt is given once, and one answer reaches the provider however often it is sent', async () => {
  const w = world();
  await send(w);
  await w.emit(prompt);
  await w.emit(prompt);
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).events.length, 1);
  await w.clock.advance(limits.lostContactMs * 2);
  assert.equal(w.answers.length, 0);
  const yes = { operation: 'launch-1', prompt: 'p1', decision: 'approve', choice: null, expired: false };
  const replies = await Promise.all([w.executor.answer(yes), w.executor.answer(yes)]);
  assert.deepEqual(replies, [{ ok: true, repeated: false }, { ok: true, repeated: true }]);
  assert.deepEqual(await w.executor.answer({ ...yes, decision: 'decline' }), { ok: false, code: 'card_changed' });
  w.boot();
  assert.deepEqual(await w.executor.answer(yes), { ok: true, repeated: true });
  assert.deepEqual(w.answers, [yes]);
  assert.deepEqual(await w.executor.answer({ ...yes, prompt: 'p2' }), { ok: false, code: 'not_found' });
});

test('a stop stays stopping until the provider confirms it', async () => {
  const w = world();
  assert.deepEqual(await w.executor.stop({ operation: 'launch-1' }), { ok: true, state: 'none' });
  await send(w);
  assert.deepEqual(await w.executor.stop({ operation: 'launch-1' }), { ok: true, state: 'stopping' });
  assert.deepEqual(await w.executor.stop({ operation: 'launch-1' }), { ok: true, state: 'stopping' });
  assert.equal(w.stops, 1);
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).state, 'stopping');
  await w.emit({ type: 'stopped' });
  assert.deepEqual(await w.executor.stop({ operation: 'launch-1' }), { ok: true, state: 'ended' });
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).state, 'ended');
  assert.deepEqual((await w.executor.lookup({ operation: 'launch-1' })).value, { text: null, outcome: 'stopped', files: [], usage: null, at: T0 });
});

test('a stop after a restart stays stopping', async () => {
  const w = world();
  await send(w);
  await w.executor.stop({ operation: 'launch-1' });
  w.boot();
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).state, 'stopping');
});

test('past the deadline the provider is stopped', async () => {
  const w = world();
  await send(w);
  await w.clock.advance(600000);
  assert.equal(w.stops, 0);
  await w.clock.advance(60001);
  assert.equal(w.stops, 1);
});

test('events are numbered and read again from any number', async () => {
  const w = world();
  await send(w);
  w.emit({ type: 'progress', text: 'one' });
  w.emit({ type: 'progress', text: 'two', afterMs: 5 });
  await w.emit({ type: 'progress', text: 'three' });
  const all = (await w.executor.poll({ operation: 'launch-1', after: 0 })).events;
  assert.deepEqual(all, ['one', 'two', 'three'].map((text, index) => ({ seq: index + 1, at: T0, operation: 'launch-1', type: 'progress', text })));
  assert.deepEqual((await w.executor.poll({ operation: 'launch-1', after: 2 })).events, all.slice(2));
  w.boot();
  assert.deepEqual((await w.executor.poll({ operation: 'launch-1', after: 1 })).events, all.slice(1));
});

test('a poll of an unknown operation starts nothing', async () => {
  const w = world();
  assert.deepEqual(await w.executor.poll({ operation: 'launch-1', after: 0 }), { ok: false, code: 'not_found' });
  assert.equal(w.starts.length, 0);
  assert.equal(w.store.appends(), 0);
  assert.deepEqual(await w.executor.lookup({ operation: 'launch-1' }), { ok: true, found: 'none', value: null });
});

test('a launch without one bound value is refused', async () => {
  const w = world();
  const nullable = new Set(['continuity', 'effort', 'approver']);
  const without = [];
  for (const field of Object.keys(launch())) {
    const missing = launch();
    delete missing[field];
    without.push([`absent ${field}`, missing], [`undefined ${field}`, launch({ [field]: undefined })]);
    if (!nullable.has(field)) without.push([`null ${field}`, launch({ [field]: null })]);
  }
  for (const field of Object.keys(launch().budget)) without.push([`budget.${field}`, launch({ budget: { ...launch().budget, [field]: undefined } })]);
  without.push(['resultTo.chat', launch({ resultTo: { turn: null } })], ['resultTo.turn', launch({ resultTo: { chat: 'chat-1' } })]);
  for (const [name, one] of without) assert.deepEqual(await send(w, one), { ok: false, code: 'invalid_input' }, name);
  assert.equal(w.starts.length, 0);
  assert.equal(w.store.appends(), 0);
});

test('the capability reaches the provider and stands in no store, reply or log', async t => {
  const logged = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, name, (...args) => logged.push(args));
  const w = world();
  const marker = 'the-bridge-marker';
  const one = launch({ bridge: 'fd' });
  const replies = [await send(w, one, marker), await send(w, one, marker)];
  assert.equal(w.starts[0].capability, marker);
  await w.emit(report);
  replies.push(await w.executor.poll({ operation: 'launch-1', after: 0 }), await w.executor.lookup({ operation: 'launch-1' }));
  assert.doesNotMatch(w.store.text(), new RegExp(marker));
  assert.doesNotMatch(JSON.stringify([replies, logged]), new RegExp(marker));
});

test('each refusal has its code', async () => {
  const cases = [
    ['not_found', { machine: 'machine-2', target: { kind: 'machine', id: 'machine-2', revision: null } }],
    ['coordinator_offline', { epoch: 3 }],
    ['expired', { deadline: T0 - 60001 }],
    ['needs_person', { needsApprover: true }],
    ['target_not_granted', {}, w => { w.consented = false; }],
    ['unsupported', {}, w => { w.installed = false; }],
    ['unsupported', { mode: 'plan' }],
    ['stale_revision', { routeRevision: 'r0' }]
  ];
  for (const [code, over, set] of cases) {
    const w = world();
    set?.(w);
    assert.deepEqual(await send(w, launch(over)), { ok: false, code }, code);
    assert.equal(w.starts.length, 0);
    assert.equal(w.store.appends(), 0);
  }
  const w = world();
  assert.deepEqual(await w.executor.do(command({ target: { kind: 'machine', id: 'machine-2', revision: null } })), { ok: false, code: 'not_found' });
  assert.equal(w.effects.length, 0);
});

test('a message reaches the function of its name', async () => {
  const w = world();
  const receive = (op, body) => w.executor.receive({ id: 'm1', op, body });
  assert.equal((await receive('do', command())).ok, true);
  assert.deepEqual(await receive('launch', { launch: launch(), capability: null }), { ok: true, state: 'started' });
  assert.equal((await receive('poll', { operation: 'launch-1', after: 0 })).state, 'running');
  assert.equal((await receive('lookup', { operation: 'launch-1' })).found, 'running');
  assert.equal((await receive('stop', { operation: 'launch-1' })).state, 'stopping');
  assert.deepEqual(await receive('answer', { operation: 'launch-1', prompt: 'p', decision: 'approve', choice: null, expired: false }), { ok: false, code: 'not_found' });
  assert.equal((await receive('withdraw', { operation: 'op-9' })).state, 'withdrawn');
  assert.deepEqual(await receive('acknowledge', { operation: 'launch-1' }), { ok: true });
  assert.deepEqual(await receive('constructor', {}), { ok: false, code: 'unsupported' });
});

test('an answer that was stored and not given reaches the provider on its repeat', async () => {
  for (const when of ['before', 'after']) {
    const w = world();
    await send(w);
    await w.emit(prompt);
    const yes = { operation: 'launch-1', prompt: 'p1', decision: 'approve', choice: null, expired: false };
    w.store.fault({ at: 1, when });
    await assert.rejects(w.executor.answer(yes));
    assert.equal(w.answers.length, 0);
    assert.deepEqual(await w.executor.answer(yes), { ok: true, repeated: false }, when);
    assert.deepEqual(await w.executor.answer(yes), { ok: true, repeated: true }, when);
    assert.deepEqual(w.answers, [yes], when);
  }
});

test('an answer that can no longer be given is not called repeated', async () => {
  const w = world();
  await send(w);
  await w.emit(prompt);
  const yes = { operation: 'launch-1', prompt: 'p1', decision: 'approve', choice: null, expired: false };
  w.store.fault({ at: 1, when: 'after' });
  await assert.rejects(w.executor.answer(yes));
  await w.emit(report);
  assert.deepEqual(await w.executor.answer(yes), { ok: false, code: 'expired' });
  assert.equal(w.answers.length, 0);
});

test('a report or a stop confirmation that could not be stored is stored later', async () => {
  for (const event of [report, { type: 'stopped' }]) for (const when of ['before', 'after']) for (const read of ['poll', 'lookup']) {
    const where = `${event.type}, ${when}, ${read}`;
    const w = world();
    await send(w);
    w.store.fault({ at: 1, when });
    await w.emit(event);
    await w.clock.advance(5000);
    if (read === 'poll') {
      const reply = await w.executor.poll({ operation: 'launch-1', after: 0 });
      assert.equal(reply.state, 'ended', where);
      assert.deepEqual(reply.events.map(one => [one.seq, one.type, one.at]), [[1, event.type, T0]], where);
    } else {
      const reply = await w.executor.lookup({ operation: 'launch-1' });
      assert.equal(reply.found, 'report', where);
      assert.equal(reply.value.at, T0, where);
    }
    assert.equal(w.starts[0].signal.aborted, true, where);
    w.boot();
    assert.equal((await w.executor.poll({ operation: 'launch-1', after: 0 })).events.length, 1, where);
  }
});

test('events keep their order when one of them could not be stored', async () => {
  const w = world();
  await send(w);
  w.store.fault({ at: 1, when: 'before' });
  await w.emit({ type: 'progress', text: 'one' });
  await w.emit({ type: 'progress', text: 'two' });
  const { events } = await w.executor.poll({ operation: 'launch-1', after: 0 });
  assert.deepEqual(events.map(one => [one.seq, one.text]), [[1, 'one'], [2, 'two']]);
});

test('a launch with an input or a target that misses a value is refused', async () => {
  const w = world();
  const input = { id: 'note-1', revision: 1, sha: 'sha', name: 'name', text: 'text' };
  const target = launch().target;
  const without = [['inputs no list', { inputs: {} }], ['input no object', { inputs: [null] }]];
  for (const field of Object.keys(input)) without.push([`input.${field}`, { inputs: [{ ...input, [field]: undefined }] }], [`null input.${field}`, { inputs: [{ ...input, [field]: null }] }]);
  for (const field of Object.keys(target)) without.push([`target.${field}`, { target: { ...target, [field]: undefined } }]);
  without.push(['null target.kind', { target: { ...target, kind: null } }], ['null target.id', { target: { ...target, id: null } }]);
  for (const [name, over] of without) assert.deepEqual(await send(w, launch(over)), { ok: false, code: 'invalid_input' }, name);
  assert.equal(w.starts.length, 0);
  assert.deepEqual(await send(w, launch({ inputs: [input] })), { ok: true, state: 'started' });
});

test('an operation whose state cannot be read gets no reply, and never none', async () => {
  for (const when of ['before', 'after']) {
    const w = world();
    await send(w);
    w.store.fault({ at: 1, when });
    w.store.hold(true);
    await assert.rejects(w.executor.do(command()));
    const reads = {
      lookup: () => w.executor.lookup({ operation: 'op-1' }),
      poll: () => w.executor.poll({ operation: 'launch-1', after: 0 }),
      stop: () => w.executor.stop({ operation: 'launch-1' }),
      answer: () => w.executor.answer({ operation: 'launch-1', prompt: 'p1', decision: 'approve', choice: null, expired: false }),
      acknowledge: () => w.executor.acknowledge({ operation: 'launch-1' }),
      withdraw: () => w.executor.withdraw({ operation: 'op-1' })
    };
    for (const [name, read] of Object.entries(reads)) await assert.rejects(read(), /writer_held/, `${name}, ${when}`);
    w.store.hold(false);
    assert.equal((await reads.lookup()).found, when === 'after' ? 'reserved' : 'none', when);
    assert.equal((await reads.poll()).state, 'running', when);
    assert.equal(w.effects.length, 0);
  }
});

test('a report that meets a store that cannot be reopened is kept', async () => {
  const w = world();
  await send(w);
  w.store.fault({ at: 1, when: 'before' });
  w.store.hold(true);
  await w.emit(report);
  await assert.rejects(w.executor.lookup({ operation: 'launch-1' }), /writer_held/);
  w.store.hold(false);
  assert.equal((await w.executor.lookup({ operation: 'launch-1' })).found, 'report');
});

test('an event that cannot be copied, or is no event, does not throw into the provider', async () => {
  const w = world();
  await send(w);
  for (const event of [null, undefined, { type: 'progress', text: () => 1 }]) await w.emit(event);
  assert.deepEqual((await w.executor.poll({ operation: 'launch-1', after: 0 })).events, []);
});

test('an event that arrives while the store cannot be reopened is kept too', async () => {
  const w = world();
  await send(w);
  w.store.fault({ at: 1, when: 'before' });
  w.store.hold(true);
  await w.emit({ type: 'progress', text: 'one' });
  await w.emit(report);
  w.store.hold(false);
  const { events } = await w.executor.poll({ operation: 'launch-1', after: 0 });
  assert.deepEqual(events.map(one => [one.seq, one.type]), [[1, 'progress'], [2, 'report']]);
});

// The question before each input, as an effect of this test asks it. asked holds every answer it got.
const asking = (w, times = 1, between = () => {}) => {
  w.asked = [];
  w.perform = async (command, { may }) => {
    w.effects.push(command.operation);
    for (let at = 0; at < times; at += 1) {
      if (at) await between();
      w.asked.push(may());
    }
    return copy(w.seen);
  };
};
const no = (state, code) => ({ ok: false, state, code });

test('a refusal by ready reserves nothing, and a later withdraw answers withdrawn', async () => {
  const w = world();
  const looked = [];
  w.ready = command => { looked.push(command.operation); return 'stale_revision'; };
  w.boot();
  assert.deepEqual(await w.executor.do(command()), { ok: false, code: 'stale_revision' });
  assert.equal(w.store.appends(), 0);
  assert.deepEqual(await w.executor.lookup({ operation: 'op-1' }), { ok: true, found: 'none', value: null });
  assert.deepEqual(await w.executor.withdraw({ operation: 'op-1' }), { ok: true, state: 'withdrawn' });
  assert.deepEqual(looked, ['op-1']);
  assert.equal(w.effects.length, 0);
  // a throw, and an answer that is neither null nor a code, refuse as unsupported
  for (const ready of [() => { throw new Error('gone'); }, () => undefined]) {
    w.ready = ready;
    w.boot();
    assert.deepEqual(await w.executor.do(command({ operation: 'op-2' })), { ok: false, code: 'unsupported' });
  }
  w.ready = () => null;
  w.boot();
  assert.equal((await w.executor.do(command({ operation: 'op-2' }))).ok, true);
});

test('ready is not asked for a known operation', async () => {
  const w = world();
  let asked = 0;
  w.ready = () => { asked += 1; return null; };
  w.boot();
  const first = await w.executor.do(command());
  assert.equal(asked, 1);
  w.ready = () => { asked += 1; return 'not_found'; };
  w.boot();
  assert.deepEqual(await w.executor.do(command()), first);
  assert.deepEqual(await w.executor.do(command({ digest: 'digest-2' })), { ok: false, code: 'key_reused' });
  await w.executor.withdraw({ operation: 'op-2' });
  assert.deepEqual(await w.executor.do(command({ operation: 'op-2' })), { ok: false, code: 'expired' });
  assert.equal(asked, 1);
});

test('may asks the deadline, then the epoch, then the authority, and a throw or a missing answer is a no', async () => {
  // What perform is told where the clock, the epoch and the authority say this after the effect has begun.
  const told = async ({ late = false, newer = false, authority }) => {
    const w = world();
    let heard = 0;
    w.may = authority && (asked => { heard += 1; return authority(asked); });
    w.boot();
    w.perform = async (order, { may }) => {
      if (late) await w.clock.advance(61001);
      if (newer) w.epoch += 1;
      w.asked = may();
      return copy(w.seen);
    };
    await w.executor.do(command());
    return [w.asked, heard];
  };
  const yes = () => ({ ok: true });
  assert.deepEqual(await told({ late: true, newer: true, authority: yes }), [no('blocked', 'expired'), 0]);
  assert.deepEqual(await told({ newer: true, authority: yes }), [no('unavailable', 'coordinator_offline'), 0]);
  assert.deepEqual(await told({ authority: yes }), [{ ok: true }, 1]);
  assert.deepEqual(await told({ authority: () => no('stopped', null) }), [no('stopped', null), 1]);
  for (const authority of [() => { throw new Error('lost'); }, () => undefined, () => null, async () => ({ ok: true })]) {
    assert.deepEqual(await told({ authority }), [no('blocked', 'not_found'), 1]);
  }
  assert.deepEqual(await told({}), [no('blocked', 'not_found'), 0]);
  // the authority is asked about this command
  let about;
  await told({ authority: asked => { about = asked; return { ok: true }; } });
  assert.deepEqual(about, command());
});

test('a no stays a no for that operation, also when the authority changes its mind', async () => {
  const w = world();
  let answer = { ok: true }, heard = 0;
  w.may = () => { heard += 1; return answer; };
  w.boot();
  const changes = [no('blocked', 'connection_paused'), { ok: true }];
  asking(w, 3, () => { answer = changes.shift(); });
  await w.executor.do(command());
  assert.deepEqual(w.asked, [{ ok: true }, no('blocked', 'connection_paused'), no('blocked', 'connection_paused')]);
  assert.equal(heard, 2);
  // another operation is asked afresh
  asking(w);
  await w.executor.do(command({ operation: 'op-2' }));
  assert.deepEqual(w.asked, [{ ok: true }]);
});

test('a tab command that names another machine is refused with not_found, and one that names none with invalid_input', async () => {
  const w = world();
  const tab = { kind: 'tab', id: 'handle-1', revision: 1 };
  const on = (input, over = {}) => command({ target: tab, input, ...over });
  assert.deepEqual(await w.executor.do(on({ machine: 'machine-2' })), { ok: false, code: 'not_found' });
  assert.deepEqual(await w.executor.do(on({})), { ok: false, code: 'invalid_input' });
  const byTextId = on({}, { textId: 'text-1' });
  delete byTextId.input;
  assert.deepEqual(await w.executor.do(byTextId), { ok: false, code: 'invalid_input' });
  assert.equal(w.store.appends(), 0);
  assert.equal(w.effects.length, 0);
  assert.equal((await w.executor.do(on({ machine: MACHINE }))).receipt.target.kind, 'tab');
  // another kind names its machine the same way, and passes without one
  const note = input => command({ operation: 'op-2', target: { kind: 'note', id: 'note-1', revision: 1 }, input });
  assert.deepEqual(await w.executor.do(note({ machine: 'machine-2' })), { ok: false, code: 'not_found' });
  assert.equal((await w.executor.do(note({}))).ok, true);
});

test('a stopped effect that sent nothing has a receipt with proof null', async () => {
  const w = world();
  for (const [operation, outcome] of [['op-1', 'stopped'], ['op-2', 'failed']]) {
    w.seen = { outcome, proof: null, revision: null, evidence: null, data: [] };
    const { receipt } = await w.executor.do(command({ operation }));
    assert.deepEqual([receipt.outcome, receipt.proof], [outcome, null]);
    assert.deepEqual((await w.executor.lookup({ operation })).value, receipt);
  }
  // what is done was handed over, and no proof at all is no answer
  for (const [operation, seen] of [['op-3', { outcome: 'done', proof: null }], ['op-4', { outcome: 'stopped' }]]) {
    w.seen = seen;
    assert.deepEqual(await w.executor.do(command({ operation })), { ok: false, code: 'unknown_outcome' });
  }
});

const later = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));

test('a held poll is answered at the first new event, and events that came together are answered together', async () => {
  const w = world();
  await send(w);
  let reply;
  const held = w.executor.poll({ operation: 'launch-1', after: 0, wait: 20000 }).then(value => { reply = value; });
  await later();
  assert.equal(reply, undefined);
  w.emit({ type: 'progress', text: 'one' });
  w.emit({ type: 'progress', text: 'two' });
  await held;
  assert.deepEqual(reply.events.map(one => one.text), ['one', 'two']);
});

test('a held poll is answered at a change of state and when wait is over, and holds up no other op', async () => {
  const w = world();
  await send(w);
  let reply;
  let held = w.executor.poll({ operation: 'launch-1', after: 0, wait: 3000 }).then(value => { reply = value; });
  assert.deepEqual(await w.executor.answer({ operation: 'launch-1', prompt: 'none', decision: 'approve', choice: null, expired: false }), { ok: false, code: 'not_found' });
  await w.clock.advance(2999);
  assert.equal(reply, undefined);
  await w.clock.advance(1);
  await held;
  assert.deepEqual(reply, { ok: true, state: 'running', events: [] });
  reply = undefined;
  held = w.executor.poll({ operation: 'launch-1', after: 0, wait: 20000 }).then(value => { reply = value; });
  await later();
  await w.executor.stop({ operation: 'launch-1' });
  await held;
  assert.equal(reply.state, 'stopping');
});

test('a wait above 25,000 holds 25,000, and a run that has ended is answered at once', async () => {
  const w = world();
  await send(w);
  let reply;
  const held = w.executor.poll({ operation: 'launch-1', after: 0, wait: 90000 }).then(value => { reply = value; });
  await later();
  await w.clock.advance(25000);
  await held;
  assert.equal(reply.state, 'running');
  await w.emit(report);
  assert.equal((await w.executor.poll({ operation: 'launch-1', after: 1, wait: 20000 })).state, 'ended');
});

test('look reserves nothing, a repeat looks again, and a do of the same operation is untouched. An old epoch and a wrong machine are refused for look as for do', async () => {
  const w = world();
  w.seen = { ...w.seen, data: [{ kind: 'synthetic' }] };
  const asked = [];
  w.may = command => { asked.push(command.operation); return { ok: false, state: 'blocked', code: 'not_found' }; };
  w.perform = async (command, { may }) => {
    w.effects.push(command.operation);
    return may().ok ? copy(w.seen) : { outcome: 'stopped', proof: null, data: [] };
  };
  w.boot();
  const first = await w.executor.look(command());
  assert.equal(first.ok, true);
  assert.equal(first.receipt.id, 'receipt-1');
  assert.deepEqual(first.data, [{ kind: 'synthetic' }]);
  assert.deepEqual(await w.executor.receive({ id: 'm1', op: 'look', body: command() }), first);
  assert.equal(w.effects.length, 2);
  assert.equal(w.store.appends(), 0);
  // may of a look asks no coordinator.
  assert.deepEqual(asked, []);
  w.may = () => ({ ok: true });
  w.boot();
  const done = await w.executor.do(command());
  assert.equal(done.ok, true);
  assert.equal('data' in done, false);
  assert.equal(w.effects.length, 3);
  for (const over of [{ epoch: 3 }, { target: { kind: 'machine', id: 'machine-2', revision: null } }, { deadline: T0 - 60001 }, { needsApprover: true }]) {
    const one = { operation: 'op-9', ...over };
    assert.deepEqual(await w.executor.look(command(one)), await w.executor.do(command(one)));
  }
  assert.equal(w.effects.length, 3);
});

test('a look that is not done answers not_found or the code that perform names, and ready refuses it first', async () => {
  const w = world();
  w.seen = { outcome: 'failed', proof: null, data: [] };
  assert.deepEqual(await w.executor.look(command()), { ok: false, code: 'not_found' });
  w.seen = { outcome: 'failed', proof: null, code: 'unsupported', data: [] };
  assert.deepEqual(await w.executor.look(command()), { ok: false, code: 'unsupported' });
  w.ready = () => 'stale_revision';
  w.boot();
  assert.deepEqual(await w.executor.look(command()), { ok: false, code: 'stale_revision' });
  assert.equal(w.effects.length, 2);
  assert.equal(w.store.appends(), 0);
});

test('a launch hands its model to revision and modes: with three routes of one provider the second model starts, and the revision of the first is stale_revision', async () => {
  const w = world();
  const routes = { 'model-1': ['r1', ['default']], 'model-2': ['r2', ['plan']], 'model-3': ['r3', ['default']] };
  w.provider.revision = (id, model) => routes[model]?.[0];
  w.provider.modes = (id, model) => routes[model]?.[1] ?? [];
  w.boot();
  const second = over => launch({ model: 'model-2', mode: 'plan', permission: 'plan', routeRevision: 'r2', ...over });
  assert.deepEqual(await send(w, second({ operation: 'launch-0', routeRevision: 'r1' })), { ok: false, code: 'stale_revision' });
  assert.deepEqual(await send(w, second()), { ok: true, state: 'started' });
  assert.equal(w.starts[0].launch.model, 'model-2');
});

test('a usage event without the two fields is kept and looked up without them', async () => {
  const w = world();
  await send(w);
  const usage = { type: 'usage', input: 5, output: 2, cached: 1, source: 'provider' };
  await w.emit(usage);
  const extra = { cacheWrite: 3, cost: { currency: 'USD', amount: 7 } };
  await w.emit({ ...usage, ...extra, cacheWrite: undefined, cost: undefined });
  const [kept, also] = (await w.executor.poll({ operation: 'launch-1', after: 0 })).events;
  for (const one of [kept, also]) assert.deepEqual(Object.keys(one).sort(), ['at', 'cached', 'input', 'operation', 'output', 'seq', 'source', 'type']);
  await w.emit(report);
  assert.deepStrictEqual((await w.executor.lookup({ operation: 'launch-1' })).value.usage, { input: 5, output: 2, cached: 1, source: 'provider' });
  const other = world();
  await send(other);
  await other.emit({ ...usage, ...extra });
  assert.deepEqual((await other.executor.poll({ operation: 'launch-1', after: 0 })).events[0].cost, extra.cost);
  await other.emit(report);
  assert.deepStrictEqual((await other.executor.lookup({ operation: 'launch-1' })).value.usage, { input: 5, output: 2, cached: 1, source: 'provider', ...extra });
});

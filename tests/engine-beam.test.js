import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createBeamTask } from '../hub/engine-beam.js';
import { fakeBeam } from './simulator/beam-extension.js';

const skip = process.platform === 'win32';
const page = 'https://docs.example.com/start';
const portal = 'https://luma.kaikoh.io';
const click = { op: 'click', role: 'button', name: 'Show results' };
const fill = { op: 'fill', role: 'textbox', name: 'Search', text: 'blue chairs' };
const ownSurfaces = [
  portal, portal + '/chat', 'https://www.luma.kaikoh.io', 'https://LUMA.kaikoh.io:443', 'https://kaikoh.io',
  'https://www.kaikoh.io/passport', 'https://consent.example', 'http://127.0.0.1:4173', 'http://localhost:4173',
  'https://machine.tail1234.ts.net:9443', 'luma://open', 'about:blank'
];

// Contract 3A as plain data: the answers that these addresses get. The real file is another piece's.
const refusedOrigins = new Set([portal, 'https://www.luma.kaikoh.io', 'https://kaikoh.io', 'https://www.kaikoh.io',
  'https://consent.example']);
const surfaces = {
  address(value) {
    let url;
    try { url = new URL(value); } catch { return { ok: false, code: 'unsupported', at: 'address' }; }
    if (url.protocol !== 'https:' || url.port || url.hostname === 'localhost' || url.hostname.endsWith('.ts.net')) {
      return { ok: false, code: 'unsupported', at: 'address' };
    }
    if (refusedOrigins.has(url.origin)) return { ok: false, code: 'unsupported', at: 'own-surface' };
    return { ok: true, origin: url.origin, href: url.href };
  }
};

const command = ({ address = page, steps = [click], ...rest } = {}) => ({
  v: 1, operation: randomUUID(), run: randomUUID(), step: 'one', action: 'beam.act', version: 1,
  target: { kind: 'tab', id: 'new', revision: null }, workspace: 'owner',
  input: { machine: 'mac', tab: 'new', address, goal: 'Show the results', steps }, ...rest
});
const yes = () => ({ ok: true });
const answer = (outcome, proof) => ({ outcome, proof, revision: null, evidence: null, data: [] });

async function world(t) {
  const fake = await fakeBeam();
  t.after(() => fake.close());
  const task = createBeamTask({ beams: fake.beams, surfaces, newChat: randomUUID });
  // One round trip on the same socket: every packet the hub sent before it has arrived.
  const packets = async () => {
    await fake.beams.send([...fake.beams.links.keys()][0], 'ping');
    return fake.calls.map(call => call.op).filter(op => op !== 'ping');
  };
  return { ...fake, task, packets };
}

test('each own surface as address: refused by ready, and no packet leaves the hub', { skip }, async t => {
  const { task, packets } = await world(t);
  for (const address of ownSurfaces) {
    assert.equal(task.ready(command({ address })), 'unsupported', address);
    assert.deepEqual(await task.perform(command({ address }), { may: yes }), answer('failed', null), address);
  }
  assert.deepEqual(await packets(), []);
});

test('a new tab is opened, looked at and used, and the packets are open, inspect, act, inspect. For two steps they are open, inspect, act, inspect, inspect, act, inspect', { skip }, async t => {
  const one = await world(t);
  assert.equal(one.task.ready(command()), null);
  assert.deepEqual(await one.task.perform(command(), { may: yes }), answer('done', 'dispatched'));
  assert.deepEqual(await one.packets(), ['open', 'inspect', 'act', 'inspect']);
  assert.equal(one.calls[0].url, page);

  const two = await world(t);
  assert.deepEqual(await two.task.perform(command({ steps: [fill, click] }), { may: yes }), answer('done', 'dispatched'));
  assert.deepEqual(await two.packets(), ['open', 'inspect', 'act', 'inspect', 'inspect', 'act', 'inspect']);
  assert.deepEqual(two.calls.filter(call => call.op === 'act').map(({ action, ref, value }) => ({ action, ref, value })),
    [{ action: 'fill', ref: 1, value: 'blue chairs' }, { action: 'click', ref: 0, value: undefined }]);
});

test('the tab shows a surface of Luma, or no address, before an input: no act packet', { skip }, async t => {
  for (const shown of [portal, 'https://consent.example', null]) {
    const { task, show, packets } = await world(t);
    show(shown);
    assert.deepEqual(await task.perform(command(), { may: yes }), answer('failed', null), String(shown));
    assert.deepEqual(await packets(), ['open', 'inspect'], String(shown));
  }
});

test('it shows one after the last input: failed, and nothing follows', { skip }, async t => {
  for (const shown of [portal, null]) {
    const { task, show, packets } = await world(t);
    show(shown, { afterAct: true });
    assert.deepEqual(await task.perform(command(), { may: yes }), answer('failed', 'dispatched'), String(shown));
    assert.deepEqual(await packets(), ['open', 'inspect', 'act', 'inspect'], String(shown));
  }
});

test('the end comes while the input waits in Beam\'s queue: no act packet', { skip }, async t => {
  const { task, beams, packets } = await world(t);
  const gate = Promise.withResolvers();
  const action = beams.action.bind(beams);
  let ended = false;
  beams.action = (tab, owner, data) => {
    if (data.op !== 'click') return action(tab, owner, data);
    const ahead = beams.queue(tab.key, 'human', () => gate.promise);
    const queued = action(tab, owner, data);
    ended = true;
    gate.resolve();
    return ahead.then(() => queued);
  };
  const may = () => ended ? { ok: false, state: 'blocked', code: 'not_found' } : { ok: true };
  assert.deepEqual(await task.perform(command(), { may }), answer('stopped', null));
  assert.equal(ended, true);
  assert.deepEqual(await packets(), ['open', 'inspect']);
});

test('an act whose answer is lost makes perform throw and is not sent again', { skip }, async t => {
  const { task, beams, packets } = await world(t);
  const send = beams.send.bind(beams);
  beams.send = (beam, op, input) => {
    const sent = send(beam, op, input);
    if (op === 'act') {
      // The packet has left. Its answer finds nobody waiting, as after Beam's own time limit.
      const { pending } = beams.links.get(beam);
      for (const [id, request] of pending) {
        clearTimeout(request.timer);
        pending.delete(id);
        request.reject(new Error('answer lost'));
      }
    }
    return sent;
  };
  await assert.rejects(task.perform(command({ steps: [click, click] }), { may: yes }), /answer lost/);
  await delay(50);
  assert.deepEqual(await packets(), ['open', 'inspect', 'act']);
});

test('beam.replay and a target other than \'new\' are unsupported', { skip }, async t => {
  const { task, packets } = await world(t);
  for (const other of [command({ action: 'beam.replay' }), command({ target: { kind: 'tab', id: 'profile:4', revision: null } })]) {
    assert.equal(task.ready(other), 'unsupported');
    assert.deepEqual(await task.perform(other, { may: yes }), answer('failed', null));
  }
  assert.deepEqual(await packets(), []);
});

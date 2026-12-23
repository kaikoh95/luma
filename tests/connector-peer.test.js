import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, copyFileSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { observePeer } from '../hub/connector-peer.js';

const skip = process.platform !== 'darwin' && 'skipped: the native checks need macOS';
const source = fileURLToPath(new URL('../mac/Peer/peer.c', import.meta.url));
const entitlements = fileURLToPath(new URL('../mac/Launcher/Node.entitlements', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'lp-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const run = (command, args, options) => execFileSync(command, args, { encoding: 'utf8', timeout: 30_000, ...options });

function compile(name, ...flags) {
  const binary = join(folder, name);
  run('xcrun', ['clang', '-O2', '-Wall', '-Wextra', '-Werror', ...flags, source, '-o', binary]);
  return binary;
}
let built;
const helper = () => built ??= compile('luma-peer');

function script(name, body) {
  const path = join(folder, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function within(ms, promise, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function listen(name, options) {
  const path = join(folder, name);
  assert.ok(Buffer.byteLength(path) < 103, 'the socket path is too long');
  const server = net.createServer(options);
  await new Promise((resolve, reject) => server.once('error', reject).listen(path, resolve));
  return { path, server, accept: () => within(5000, new Promise(resolve => server.once('connection', resolve)), 'accept') };
}

// The client sends its PID, and one more line for each byte it is sent.
const client = `const s = require('node:net').connect(process.argv[1], () => s.write(process.pid + '\\n'));
s.on('data', () => s.write('after\\n'));
s.on('end', () => process.exit());`;
// The middle process only starts the client and waits for it.
const middle = `require('node:child_process').spawn(process.execPath, ['-e', process.argv[2], process.argv[1]], { stdio: 'ignore' });`;

function line(socket) {
  return within(5000, new Promise(resolve => {
    let text = '';
    const read = chunk => {
      text += chunk;
      if (!text.includes('\n')) return;
      socket.off('data', read);
      socket.pause();
      resolve(text.slice(0, text.indexOf('\n')));
    };
    socket.on('data', read);
    socket.resume();
  }), 'reading the client');
}

// The children of this process, apart from the ps that lists them.
function children() {
  const ps = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 10_000 });
  return ps.stdout.trim().split('\n').map(row => row.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid]) => ppid === process.pid && pid !== ps.pid).map(([pid]) => pid);
}
const parentOf = pid => Number(run('ps', ['-o', 'ppid=', '-p', String(pid)]).trim());

test('FIRST: a copy of the Node that runs the test is signed ad hoc as build.sh does. codesign -d shows no get-task-allow and only allow-jit, and it runs a hot loop, WebAssembly, node:crypto and node:sqlite', { skip }, () => {
  const copy = join(folder, 'node');
  copyFileSync(process.execPath, copy);
  run('codesign', ['--force', '--sign', '-', '--timestamp=none', '--options', 'runtime', '--identifier', 'node', '--entitlements', entitlements, copy]);
  const xml = run('codesign', ['-d', '--entitlements', '-', '--xml', copy], { stdio: ['ignore', 'pipe', 'ignore'] });
  const found = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml }));
  assert.deepEqual(found, { 'com.apple.security.cs.allow-jit': true });
  const shown = spawnSync('codesign', ['-d', '--verbose=2', copy], { encoding: 'utf8', timeout: 30_000 });
  assert.match(shown.stderr, /flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)/);
  const program = `
    let sum = 0; for (let i = 0; i < 1e8; i++) sum = (sum + i) % 1000003;
    const add = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]))).exports.add;
    const hash = require('node:crypto').createHash('sha256').update('abc').digest('hex').slice(0, 8);
    const { DatabaseSync } = require('node:sqlite');
    const row = new DatabaseSync(':memory:').prepare('select 6 * 7 as n').get();
    console.log(JSON.stringify([Number.isInteger(sum), add(2, 3), hash, row.n]));`;
  assert.deepEqual(JSON.parse(run(copy, ['-e', program], { env: {} })), [true, 5, 'ba7816bf', 42]);
});

test('the helper is compiled by the test with xcrun clang. It gives the PID, path and uid of a real client process and its parents up to PID 1, for a child and for a grandchild', { skip }, async () => {
  const peer = observePeer({ helper: helper() });
  const node = realpathSync(process.execPath);
  for (const [name, args, pauseOnConnect, between] of [
    ['child', path => ['-e', client, path], false, 0],
    ['grandchild', path => ['-e', middle, path, client], true, 1],
  ]) {
    const { path, server, accept } = await listen(name, { pauseOnConnect });
    const accepted = accept();
    const started = spawn(process.execPath, args(path), { stdio: 'ignore' });
    const exited = new Promise(resolve => started.once('exit', resolve));
    const socket = await accepted;
    try {
      // Read only after the answer: the helper having had the socket must not stop it.
      const answer = await peer(socket);
      const pid = Number(await line(socket));
      assert.ok(answer, `${name}: no answer`);
      assert.deepEqual([answer.pid, answer.uid, answer.path], [pid, process.getuid(), node]);
      assert.deepEqual(answer.chain[0], { pid, path: node });
      const pids = answer.chain.map(one => one.pid);
      assert.equal(pids[between + 1], process.pid);
      if (between) assert.equal(pids[1], started.pid);
      else assert.equal(pid, started.pid);
      assert.equal(pids.at(-1), 1);
      for (let i = 1; i < pids.length; i++) assert.equal(pids[i], parentOf(pids[i - 1]));
      socket.write('go');
      assert.equal(await line(socket), 'after');
    } finally {
      socket.end();
      server.close();
      await within(5000, exited, 'the client exit');
    }
  }
});

test('no descriptor, a descriptor that is no socket and a peer that has gone: null within 2 s, and no process is left', { skip }, async () => {
  const binary = helper();
  const file = openSync(join(folder, 'plain'), 'w');
  for (const stdio of [['ignore', 'pipe', 'ignore'], ['ignore', 'pipe', 'ignore', file]]) {
    const direct = spawnSync(binary, [], { stdio, env: {}, encoding: 'utf8', timeout: 2000 });
    assert.equal(direct.stdout, 'null\n');
    assert.ok(direct.status > 0);
  }
  closeSync(file);

  const peer = observePeer({ helper: binary });
  const { path, server, accept } = await listen('gone', { pauseOnConnect: true });
  const accepted = accept();
  const started = spawn(process.execPath, ['-e', `require('node:net').connect(process.argv[1], () => process.exit())`, path], { stdio: 'ignore' });
  const exited = new Promise(resolve => started.once('exit', resolve));
  const socket = await accepted;
  await within(5000, exited, 'the client exit');
  assert.equal(await within(2000, peer(socket), 'a peer that has gone'), null);
  assert.equal(await within(2000, peer(new net.Socket()), 'no descriptor'), null);
  assert.equal(await within(2000, peer(undefined), 'no socket'), null);
  socket.destroy();
  assert.equal(await within(2000, peer(socket), 'a destroyed socket'), null);
  server.close();

  // A helper that never answers is stopped.
  const slow = observePeer({ helper: script('slow', 'exec /bin/sleep 30') });
  assert.equal(await within(2000, slow({ _handle: { fd: 0 } }), 'a slow helper'), null);
  assert.deepEqual(children(), []);
});

test('the chain function of the helper, compiled for the test alone with a PID as argument: PID 1 gives its path, and the chain from a process of root that ps finds goes on to PID 1. Nothing is sent to that process', { skip }, () => {
  const binary = compile('chain', '-DPEER_CHAIN_TEST');
  const chainOf = pid => JSON.parse(run(binary, [String(pid)])).chain;
  assert.deepEqual(chainOf(1), [{ pid: 1, path: '/sbin/launchd' }]);
  const ps = spawnSync('ps', ['-axo', 'pid=,ppid=,uid='], { encoding: 'utf8', timeout: 10_000 });
  const root = ps.stdout.trim().split('\n').map(row => row.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid, uid]) => uid === 0 && pid > 1 && pid !== ps.pid && ppid !== process.pid)
    // Deeper than a child of PID 1 first, then the oldest, which is the least likely to end now.
    .sort((a, b) => (a[1] === 1) - (b[1] === 1) || a[0] - b[0]);
  const [pid] = root[0];
  const chain = chainOf(pid);
  assert.equal(chain[0].pid, pid);
  assert.ok(chain.length > 1);
  assert.equal(chain.at(-1).pid, 1);
});

test('on another system than macOS observePeer answers null and the native checks say that they were skipped', async () => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const answer = { pid: 2, uid: 3, path: '/x', chain: [{ pid: 2, path: '/x' }] };
  const peer = observePeer({ helper: script('answers', `echo '${JSON.stringify(answer)}'`) });
  // A real socket, so that on macOS only the platform decides. TCP, because every system has it.
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const socket = net.connect(server.address().port, '127.0.0.1');
  await within(5000, new Promise(resolve => socket.once('connect', resolve)), 'connect');
  if (real.value === 'darwin') assert.deepEqual(await peer(socket), answer);
  Object.defineProperty(process, 'platform', { ...real, value: 'linux' });
  try {
    assert.equal(await peer(socket), null);
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
  socket.destroy();
  server.close();
  if (process.env.LUMA_PEER_SKIP_RUN) return;
  const env = { ...process.env, LUMA_PEER_SKIP_RUN: '1' };
  delete env.NODE_TEST_CONTEXT;
  const other = spawnSync(process.execPath, [
    '--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})',
    '--test-reporter=tap', fileURLToPath(import.meta.url),
  ], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(other.status, 0, other.stdout + other.stderr);
  assert.equal(other.stdout.match(/# SKIP skipped: the native checks need macOS/g)?.length, 4);
  assert.match(other.stdout, /^# fail 0$/m);
});

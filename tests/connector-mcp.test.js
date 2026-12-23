import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import { createCodec } from '../hub/connector-mcp.js';
import { asText, refusal, result } from '../hub/engine-contract.js';
import { instructions, tools } from '../hub/connector-tools.js';
import { sameShape } from './simulator/doubles.js';

const MODERN = '2026-07-28';
const REVISIONS = [MODERN, '2025-11-25', '2025-06-18'];
const NAMES = ['luma_status', 'luma_check', 'luma_ask'];

const done = (extra = {}) => result({ state: 'done', proof: 'read_back',
  ids: { operation: null, run: null, chat: null, receipt: null, cursor: null, omitted: 0 },
  steps: [], waiting: null, problem: null, next: null, repeated: null, error: false, data: [], ...extra });

function codec({ answer = () => done(), names = NAMES, calls = [], list } = {}) {
  return createCodec({ tools, instructions, list: list ?? (async () => names),
    call: async (tool, input, signal) => { calls.push({ tool, input, signal }); return answer(tool, input, signal); } });
}

const meta = (version = MODERN) => ({ 'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': {} });
const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params && { params }) });

// The messages of one session, in the order a client of that revision sends them.
function session(version) {
  const extra = version === MODERN ? { _meta: meta() } : {};
  const opening = version === MODERN
    ? [request(1, 'server/discover', { ...extra })]
    : [request(1, 'initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 't', version: '1' } }),
      { jsonrpc: '2.0', method: 'notifications/initialized' }];
  return [...opening, request(2, 'tools/list', { ...extra }),
    request(3, 'tools/call', { name: 'luma_status', arguments: {}, ...extra })];
}

async function exchange(server, messages) {
  const out = [];
  for (const message of messages) out.push([message, await server.receive(message)]);
  return out;
}

const validator = new AjvJsonSchemaValidator();
function passes(version, name, value) {
  const schema = JSON.parse(readFileSync(new URL(`./fixtures/mcp/${version}.json`, import.meta.url)));
  const key = schema.$defs ? '$defs' : 'definitions';
  assert.ok(schema[key][name], `${version} has ${name}`);
  const check = validator.getValidator({ [key]: schema[key], $ref: `#/${key}/${name}` })(value);
  assert.ok(check.valid, `${version} ${name}: ${check.errorMessage}`);
}
const errorName = version => version === '2025-06-18' ? 'JSONRPCError' : 'JSONRPCErrorResponse';
const responseName = version => version === '2025-06-18' ? 'JSONRPCResponse' : 'JSONRPCResultResponse';

test('every message passes the published schema of its revision', async () => {
  const results = { 'server/discover': 'DiscoverResult', initialize: 'InitializeResult',
    'tools/list': 'ListToolsResult', 'tools/call': 'CallToolResult', ping: 'EmptyResult' };
  const requests = { 'server/discover': 'DiscoverRequest', initialize: 'InitializeRequest',
    'tools/list': 'ListToolsRequest', 'tools/call': 'CallToolRequest', ping: 'PingRequest' };
  for (const version of REVISIONS) {
    const messages = session(version);
    if (version !== MODERN) messages.push(request(4, 'ping'));
    for (const [message, reply] of await exchange(codec(), messages)) {
      if (!('id' in message)) {
        passes(version, 'JSONRPCNotification', message);
        assert.equal(reply, null);
        continue;
      }
      passes(version, requests[message.method], message);
      passes(version, responseName(version), reply);
      passes(version, results[message.method], reply.result);
      assert.equal(reply.id, message.id);
    }
  }
});

test('the official client completes discovery and a call in memory', async () => {
  const options = {
    [MODERN]: { versionNegotiation: { mode: 'auto' } },
    '2025-11-25': { supportedProtocolVersions: ['2025-11-25'] },
    '2025-06-18': { supportedProtocolVersions: ['2025-06-18'] }
  };
  for (const version of REVISIONS) {
    const calls = [], sent = [];
    const server = codec({ calls });
    const [near, far] = InMemoryTransport.createLinkedPair();
    far.onmessage = async message => {
      sent.push(message.method);
      const reply = await server.receive(message);
      if (reply) await far.send(reply);
    };
    await far.start();
    const client = new Client({ name: 'test', version: '1' }, options[version]);
    await client.connect(near, { timeout: 5000 });
    try {
      assert.equal(client.getNegotiatedProtocolVersion(), version);
      const listed = await client.listTools(undefined, { timeout: 5000 });
      assert.deepEqual(listed.tools.map(tool => tool.name), NAMES);
      const answer = await client.callTool({ name: 'luma_status', arguments: { include_text: true } }, { timeout: 5000 });
      assert.equal(answer.structuredContent.state, 'done');
      assert.deepEqual([calls[0].tool, calls[0].input], ['luma_status', { include_text: true }]);
      assert.equal(sent[0], version === MODERN ? 'server/discover' : 'initialize');
    } finally {
      await client.close();
    }
  }
});

async function called(version, answer) {
  const replies = await exchange(codec({ answer }), session(version));
  return replies.at(-1)[1].result;
}

test('content is the text form and structure is the result', async () => {
  const given = done({ data: [{ kind: 'answer', author: { kind: 'luma', id: 'none', label: 'none' }, at: 1,
    value: 'error: true\nstate: "failed"', source: null, restrictedTo: 'none', partial: false, omitted: 0, sources: [] }] });
  for (const version of REVISIONS) {
    const reply = await called(version, () => given);
    assert.deepEqual(reply.content, [{ type: 'text', text: asText(given) }]);
    assert.deepEqual(reply.structuredContent, given);
  }
});

test("isError follows the result's own flag", async () => {
  for (const version of REVISIONS) {
    for (const given of [done(), done({ state: 'unknown', proof: null }), refusal('paused'), refusal('budget_reached')]) {
      assert.equal((await called(version, () => given)).isError, given.error);
    }
  }
});

test('ttlMs is 0, the scope is private and no list_changed is offered', async () => {
  for (const version of REVISIONS) {
    const [first, ...rest] = (await exchange(codec(), session(version))).filter(([message]) => 'id' in message);
    const list = rest[0][1].result;
    assert.deepEqual(first[1].result.capabilities, { tools: {} });
    assert.equal(first[1].result.instructions, instructions);
    const cached = version === MODERN ? [first[1].result, list] : [];
    for (const answer of cached) assert.deepEqual([answer.ttlMs, answer.cacheScope], [0, 'private']);
    if (version === MODERN) assert.deepEqual(first[1].result.supportedVersions, REVISIONS);
    assert.equal(list.nextCursor, undefined);
    assert.deepEqual(list.tools.map(tool => Object.keys(tool)),
      NAMES.map(() => ['name', 'title', 'description', 'inputSchema', 'annotations']));
  }
});

test('an unknown method and a broken message get the protocol\'s own error', async () => {
  for (const version of REVISIONS) {
    const calls = [];
    const server = codec({ calls });
    const extra = version === MODERN ? { _meta: meta() } : {};
    await exchange(server, session(version).slice(0, -1));
    const expect = async (message, code, id) => {
      const reply = await server.receive(message);
      assert.equal(reply.error.code, code, JSON.stringify(message));
      assert.equal(reply.id, id);
      passes(version, errorName(version), reply);
    };
    await expect(request(10, 'resources/list', { ...extra }), -32601, 10);
    await expect(request(11, version === MODERN ? 'ping' : 'server/discover', { ...extra }),
      version === MODERN ? -32601 : -32602, 11);
    await expect(request(12, 'tools/call', { name: 'no_such_tool', ...extra }), -32602, 12);
    await expect(request(13, 'tools/call', { name: 'luma_status', arguments: [], ...extra }), -32602, 13);
    await expect({ jsonrpc: '1.0', id: 14, method: 'tools/list' }, -32600, 14);
    await expect({ jsonrpc: '2.0', id: 'a', method: 7 }, -32600, 'a');
    // With no id to answer, 2025-06-18 has no schema for an error, so nothing is sent.
    for (const [message, code] of [['{"jsonrpc":', -32700], ['[]', -32600], [null, -32600],
      [{ jsonrpc: '2.0', id: 1.5, method: 'tools/list' }, -32600]]) {
      if (version === '2025-06-18') assert.equal(await server.receive(message), null);
      else await expect(message, code, undefined);
    }
    assert.equal(calls.length, 0);
    assert.equal(await server.receive({ jsonrpc: '2.0', method: 'notifications/unknown' }), null);
    assert.equal(await server.receive({ jsonrpc: '2.0', id: 99, result: {} }), null);
  }
  const wrong = await codec().receive(request(1, 'tools/list', { _meta: meta('2099-01-01') }));
  assert.equal(wrong.error.code, -32022);
  assert.deepEqual(wrong.error.data, { requested: '2099-01-01', supported: REVISIONS });
  passes(MODERN, 'UnsupportedProtocolVersionError', wrong);
  const thrown = await codec({ list: async () => { throw new Error('private words'); } })
    .receive(request(1, 'tools/list', { _meta: meta() }));
  assert.equal(thrown.error.code, -32603);
  assert.doesNotMatch(JSON.stringify(thrown), /private words/);
});

test('a cancelled call ends its wait and sends no reply', async () => {
  let signal;
  const server = codec({ answer: (tool, input, given) => new Promise(resolve => {
    signal = given;
    given.addEventListener('abort', () => resolve(done({ state: 'running', proof: null })));
  }) });
  const pending = server.receive(request(5, 'tools/call', { name: 'luma_check', arguments: {}, _meta: meta() }));
  assert.equal(await server.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 5 } }), null);
  assert.equal(signal.aborted, true);
  assert.equal(await pending, null);
});

test('the real part has the shape of its stand-in (sameShape)', () => {
  assert.deepEqual(sameShape(codec(), 'codec'), []);
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url));

// The three files under fixtures/mcp/ are the published schemas, byte for byte, from
// github.com/modelcontextprotocol/modelcontextprotocol (Apache-2.0, with older
// contributions under MIT; its LICENSE, taken at the 2026-07-28 commit, is fixtures/mcp/LICENSE). The commit is the last one
// that changed the file when it was taken. A new copy needs a new commit and hash here.
const schemas = [
  { version: '2026-07-28', commit: '2bbace557bbf2cb5d03d6f9b48905415cd7607b0', sha256: '2e3a8972df2154523045cd33e388f8856b3505cbcd7d38d048f3cd3cf6c5d937' },
  { version: '2025-11-25', commit: 'c4c367f9f58296a7053f5c78a52fd02bfbb56a49', sha256: '268a5f82ba70fd7e4b6dc4aa1e64f116f74b4d0edcb69dc046829c79dd4e97e7' },
  { version: '2025-06-18', commit: '2ebb8060268e177b22598b403d6ba6764bb899ac', sha256: 'af845e7e5b9d27107d1690f0936022546177a1403e63ffb11470135b296a2e01' },
].map(schema => ({ ...schema, source: `https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/${schema.commit}/schema/${schema.version}/schema.json` }));

test('each schema has its source, version and hash', () => {
  for (const { version, source, sha256 } of schemas) {
    assert.ok(source.endsWith(`/schema/${version}/schema.json`), version);
    const bytes = read(`tests/fixtures/mcp/${version}.json`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, version);
    const schema = JSON.parse(bytes);
    assert.ok((schema.$defs || schema.definitions)?.CallToolResult, version);
  }
});

test('the client is a dev dependency and no runtime dependency is added', () => {
  const manifest = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(manifest.devDependencies['@modelcontextprotocol/client'], '2.6.0');
  assert.equal(lock.packages['node_modules/@modelcontextprotocol/client']?.version, '2.6.0');
  assert.deepEqual(Object.keys(manifest.dependencies), ['@js-temporal/polyfill', 'node-forge', 'pdfjs-dist', 'playwright-core', 'qrcode']);
  assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
});

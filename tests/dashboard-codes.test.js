import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dashboardCodes } from '../hub/dashboard-codes.js';

function setup() {
  let now = 1000;
  const codes = dashboardCodes({ clock: () => now });
  return { codes, tick: ms => { now += ms; } };
}

test('one use of a code, a second use ends the first key and every key and code that was minted from it, another family stays, 60 seconds, a ninth code', () => {
  const { codes, tick } = setup();
  const code = codes.mint();
  const first = codes.redeem(code);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, code);
  assert.equal(codes.owns(first), true);

  const second = codes.redeem(codes.mint({ key: first }));
  const third = codes.redeem(codes.mint({ key: second }));
  const open = codes.mint({ key: third });
  const other = codes.redeem(codes.mint());
  const otherOpen = codes.mint({ key: other });

  assert.equal(codes.redeem(code), null);
  for (const key of [first, second, third]) assert.equal(codes.owns(key), false);
  assert.equal(codes.redeem(open), null);
  assert.equal(codes.owns(other), true);
  assert.notEqual(codes.redeem(otherOpen), null);

  const inTime = codes.mint();
  const late = codes.mint();
  tick(59999);
  assert.notEqual(codes.redeem(inTime), null);
  tick(1);
  assert.equal(codes.redeem(late), null);
  assert.equal(codes.owns(other), true);

  const nine = Array.from({ length: 9 }, () => codes.mint());
  assert.equal(codes.redeem(nine[0]), null);
  for (const each of nine.slice(1)) assert.notEqual(codes.redeem(each), null);
});

test('a second use of a code that came from a key ends the whole family, however late', () => {
  const { codes, tick } = setup();
  const root = codes.redeem(codes.mint());
  const code = codes.mint({ key: root });
  const child = codes.redeem(code);
  tick(86_400_000);
  assert.equal(codes.owns(child), true);
  assert.equal(codes.redeem(code), null);
  assert.equal(codes.owns(root), false);
  assert.equal(codes.owns(child), false);
});

test('an expired or evicted code that was never used ends nothing', () => {
  const { codes, tick } = setup();
  const root = codes.redeem(codes.mint());
  const expired = codes.mint({ key: root, ttl: 5 });
  tick(5);
  assert.equal(codes.redeem(expired), null);
  assert.equal(codes.redeem(expired), null);
  const evicted = codes.mint({ key: root });
  for (let i = 0; i < 8; i++) codes.mint();
  assert.equal(codes.redeem(evicted), null);
  assert.equal(codes.redeem(evicted), null);
  assert.equal(codes.owns(root), true);
});

test('expired codes do not count toward the 8 open codes', () => {
  const { codes, tick } = setup();
  const oldest = codes.mint();
  for (let i = 0; i < 7; i++) codes.mint({ ttl: 5 });
  tick(5);
  codes.mint();
  assert.notEqual(codes.redeem(oldest), null);
});

test('a key of an ended family mints only dead codes, which push out no open code', () => {
  const { codes } = setup();
  const code = codes.mint();
  const key = codes.redeem(code);
  codes.redeem(code);
  const open = codes.mint();
  for (let i = 0; i < 8; i++) assert.equal(codes.redeem(codes.mint({ key })), null);
  assert.notEqual(codes.redeem(open), null);
});

test('a key the object never made begins a new family', () => {
  const { codes } = setup();
  const code = codes.mint({ key: 'app-bearer' });
  const first = codes.redeem(code);
  const second = codes.redeem(codes.mint({ key: 'app-bearer' }));
  assert.equal(codes.owns('app-bearer'), false);
  codes.redeem(code);
  assert.equal(codes.owns(first), false);
  assert.equal(codes.owns(second), true);
});

test('close ends every code and key, and non-strings give null and false', () => {
  const { codes } = setup();
  const key = codes.redeem(codes.mint());
  const open = codes.mint();
  for (const value of [undefined, null, 1, {}, [key]]) {
    assert.equal(codes.redeem(value), null);
    assert.equal(codes.owns(value), false);
  }
  codes.close();
  assert.equal(codes.owns(key), false);
  assert.equal(codes.redeem(open), null);
});

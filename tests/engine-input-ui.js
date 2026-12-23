// Contract 3C against a real page of the pinned Chromium, served in memory. HELD is made here from a page,
// its CDP session and createTab, so no other piece of wave 1 is needed.
import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright-core';
import {createTab} from '../hub/engine-tab.js';
import {createInput} from '../hub/engine-input.js';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const clock = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, {once: true});
  })
};
const site = 'https://site.example';
// Its own small surfaces: one host, and one path that stands for a page of Luma.
const surfaces = {
  address(value) {
    const url = URL.canParse(value) ? new URL(value) : null;
    return url?.protocol === 'https:' && url.host === 'site.example' && url.pathname !== '/refused'
      ? {ok: true, origin: url.origin, href: url.href}
      : {ok: false, code: 'unsupported', at: 'address'};
  }
};
const owner = {kind: 'coordinator', id: 'none', account: 'account_owner'};
const connection = {kind: 'connection', id: 'conn_synthetic', account: 'account_owner'};

// Every pointerdown, click and input of the page, as the page saw it.
const recorder = `<script>
  for (const type of ['pointerdown', 'click', 'input']) document.addEventListener(type, event => {
    const at = event.target;
    window.note({type, name: at.getAttribute('aria-label') || at.textContent.trim() || at.tagName, trusted: event.isTrusted});
  }, true);
</script>`;
const button = (name, extra = '') => `<button ${extra}>${name}</button>`;
const names = ['One', 'Two', 'Three', 'Four', 'Five'];
const pages = {
  '/form': `${names.map(name => button(name)).join('')}<input aria-label="Name"><input aria-label="Other">`,
  '/covered': `${button('Under', 'id="under"')}${button('Off', 'id="off" disabled')}
    <div id="cover" style="position:fixed;left:0;top:0;width:100px;height:40px;background:#000"></div>`,
  '/odd': `${button('Twice')}${button('Twice')}${button('Below', 'style="position:absolute;top:2000px"')}
    ${button('Hidden', 'style="position:absolute;left:0;top:200px"')}
    <div style="position:absolute;left:0;top:200px;width:200px;height:40px">on top</div>
    ${button('Half', 'style="position:absolute;left:1260px;top:300px;width:100px"')}`,
  '/first': `<a href="/next">Go</a>`,
  '/next': `${button('After')}`
};

let browser;
before(async () => { browser = await chromium.launch({headless: true, timeout: 15000}); });
after(async () => { await browser?.close(); });

async function world(t, path = '/form', options = {}) {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}});
  t.after(() => context.close());
  const page = await context.newPage();
  const record = [];
  await page.exposeFunction('note', event => record.push(event));
  await page.route(site + '/**', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><meta charset="utf-8"><body>${pages[new URL(route.request().url()).pathname]}${recorder}`
  }));
  const cdp = await context.newCDPSession(page);
  await page.goto(site + path);
  const lease = createTab({workspace: 'ws_synthetic', actor: owner, device: 'mach_synthetic', profile: 'profile_synthetic', handle: 'tab_synthetic'});
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) lease.navigate(); });
  page.on('close', () => lease.close());
  const sent = [];
  // Counts what goes to the browser, and lets a test lose an answer.
  const session = {
    send(method, params) {
      sent.push({method, ...params});
      return options.send ? options.send(method, params, () => cdp.send(method, params)) : cdp.send(method, params);
    }
  };
  const held = {handle: 'tab_synthetic', page: options.page?.(page) ?? page, cdp: session, lease, workspace: 'ws_synthetic', actor: options.actor ?? owner,
    address: () => page.url(), live: () => !page.isClosed()};
  const tabs = {held: handle => handle === held.handle ? held : null};
  const input = createInput({tabs, surfaces, clock, ...options.times});
  let operations = 0;
  const command = (steps, {by = owner, ...change} = {}) => {
    const {generation} = lease.target();
    return {
      action: 'browser.act', version: 2, operation: 'op_' + ++operations, workspace: 'ws_synthetic', requester: by, actor: by,
      target: {kind: 'tab', id: 'tab_synthetic', revision: generation},
      input: {machine: 'mach_synthetic', tab: 'tab_synthetic', revision: generation, address: page.url(), goal: 'A synthetic goal', steps},
      ...change
    };
  };
  const clicks = () => record.filter(one => one.type === 'click').map(one => one.name);
  return {page, record, sent, held, lease, input, command, clicks};
}

const click = name => ({op: 'click', role: name === 'Go' ? 'link' : 'button', name});
const type = (name, text) => ({op: 'type', role: 'textbox', name, text});
const yes = () => ({ok: true});
const no = () => ({ok: false, state: 'stopped', code: null});
const count = result => Number(result.evidence.ref.split('#')[1]);
const sha = address => 'sha256:' + createHash('sha256').update(address).digest('hex');

test('the page reports trusted events in the order of the steps', async t => {
  const w = await world(t);
  const result = await w.input.perform(w.command([click('Two'), {op: 'click', role: 'textbox', name: 'Name'}, type('Name', 'synthetic'), click('One')]), {may: yes});
  await pause(200);
  assert.deepEqual(w.record.map(one => `${one.type} ${one.name}`), [
    'pointerdown Two', 'click Two', 'pointerdown Name', 'click Name', 'input Name', 'pointerdown One', 'click One']);
  assert.ok(w.record.every(one => one.trusted));
  assert.equal(result.outcome, 'done');
  assert.equal(result.proof, 'dispatched');
  assert.equal(count(result), 4);
  assert.equal(result.evidence.kind, 'observation');
  assert.equal(result.evidence.ref, 'tab_synthetic#4');
  assert.equal(result.evidence.sha, sha(site + '/form'));
  assert.equal(result.revision, w.lease.target().generation);
  assert.deepEqual(result.data, []);
  t.diagnostic(`page record: ${w.clicks().join(', ')}; receipt: ${result.evidence.ref}`);
});

test('five steps with a no after the second: two landed, and still two after 6 seconds', async t => {
  let pressed = 0;
  const w = await world(t, '/form', {send: (method, params, go) => { if (params.type === 'mousePressed') pressed++; return go(); }});
  const result = await w.input.perform(w.command(names.map(click)), {may: () => pressed < 2 ? yes() : no()});
  await pause(6000);
  assert.deepEqual(w.clicks(), ['One', 'Two']);
  assert.equal(result.outcome, 'stopped');
  assert.equal(result.proof, 'dispatched');
  assert.equal(count(result), 2);
  t.diagnostic(`page record after 6 s: ${w.clicks().join(', ')}; receipt: ${result.evidence.ref}`);
});

test('a control that is covered or disabled is waited for, a no comes, then it is uncovered: nothing lands', async t => {
  for (const [name, uncover] of [
    ['Under', () => document.getElementById('cover').remove()],
    ['Off', () => { document.getElementById('cover').remove(); document.getElementById('off').disabled = false; }]
  ]) {
    const w = await world(t, '/covered');
    let allowed = true, settled = false;
    const running = w.input.perform(w.command([click(name)]), {may: () => allowed ? yes() : no()}).finally(() => { settled = true; });
    await pause(500);
    assert.equal(settled, false, name + ' is waited for');
    allowed = false;
    await w.page.evaluate(uncover);
    const result = await running;
    await pause(300);
    assert.deepEqual(w.record, []);
    assert.deepEqual(w.sent, []);
    assert.equal(result.outcome, 'stopped');
    assert.equal(result.proof, null);
  }
});

test('a control that never comes ends as failed after stepMs with the count that was sent', async t => {
  const w = await world(t, '/form', {times: {stepMs: 800}});
  const started = Date.now();
  const result = await w.input.perform(w.command([click('One'), click('Missing'), click('Two')]), {may: yes});
  assert.ok(Date.now() - started >= 800);
  await pause(200);
  assert.deepEqual(w.clicks(), ['One']);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.proof, 'dispatched');
  assert.equal(count(result), 1);
});

test('a control that is there twice, out of the viewport or under another one is not pressed', async t => {
  const w = await world(t, '/odd', {times: {stepMs: 500}});
  for (const name of ['Twice', 'Below', 'Hidden', 'Half']) {
    const result = await w.input.perform(w.command([click(name)]), {may: yes});
    assert.equal(result.outcome, 'failed', name);
    assert.equal(result.proof, null, name);
  }
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.record, []);
  assert.equal(await w.page.evaluate(() => scrollY), 0);
});

test('text goes only into the control that has the focus', async t => {
  const w = await world(t, '/form', {times: {stepMs: 500}});
  await w.page.getByRole('textbox', {name: 'Other'}).focus();
  const away = await w.input.perform(w.command([type('Name', 'synthetic')]), {may: yes});
  assert.equal(away.outcome, 'failed');
  assert.deepEqual(w.sent, []);
  assert.deepEqual(await w.page.locator('input').evaluateAll(all => all.map(one => one.value)), ['', '']);
  const there = await w.input.perform(w.command([{op: 'click', role: 'textbox', name: 'Name'}, type('Name', 'synthetic')]), {may: yes});
  assert.equal(there.outcome, 'done');
  assert.deepEqual(await w.page.locator('input').evaluateAll(all => all.map(one => one.value)), ['synthetic', '']);
});

test('a click that navigates ends the task before the next step. Its first page has no control of the next step, so that nothing can land before the new document stands, and the new page has it', async t => {
  const w = await world(t, '/first');
  const result = await w.input.perform(w.command([click('Go'), click('After')]), {may: yes});
  await w.page.getByRole('button', {name: 'After'}).waitFor();
  await pause(300);
  assert.deepEqual(w.clicks(), ['Go']);
  assert.equal(result.outcome, 'stopped');
  assert.equal(count(result), 1);
  assert.equal(result.evidence.sha, sha(site + '/next'));
  assert.equal(w.lease.target().control.operation, undefined, 'the owner has the tab again');
  assert.equal(result.revision, w.lease.target().generation);
});

test('a takeover by the owner ends it as stopped, also while the next control is not there, and the task does not take the tab back', async t => {
  const w = await world(t);
  const running = w.input.perform(w.command([click('One'), click('Missing')]), {may: yes});
  await pause(500);
  w.lease.takeover(owner);
  const {generation} = w.lease.target();
  const started = Date.now();
  const result = await running;
  assert.ok(Date.now() - started < 2000);
  assert.equal(result.outcome, 'stopped');
  assert.equal(count(result), 1);
  assert.equal(w.lease.target().generation, generation);
  assert.deepEqual(w.lease.target().control, owner);
});

test('a refused address of the tab ends it as failed', async t => {
  const w = await world(t);
  const running = w.input.perform(w.command([click('One'), click('Missing')]), {may: yes});
  await pause(500);
  await w.page.evaluate(() => history.pushState(null, '', '/refused'));
  const result = await running;
  assert.equal(result.outcome, 'failed');
  assert.equal(count(result), 1);
  assert.equal(result.evidence.sha, sha(site + '/refused'));
});

test('a second command that names the generation of the running task is refused with stale_revision, for the owner and for a connection, and afterwards the owner holds the tab again', async t => {
  const w = await world(t);
  let allowed = true;
  const running = w.input.perform(w.command([click('Missing')]), {may: () => allowed ? yes() : no()});
  await pause(300);
  assert.equal(w.lease.target().control.operation, 'op_1');
  for (const by of [owner, connection]) {
    const second = w.command([click('One')], {by});
    assert.equal(w.input.ready(second), 'stale_revision', by.kind);
    const result = await w.input.perform(second, {may: yes});
    assert.equal(result.outcome, 'failed', by.kind);
    assert.equal(result.proof, null, by.kind);
  }
  assert.deepEqual(w.sent, []);
  assert.equal(w.lease.target().control.operation, 'op_1', 'a refused command takes nothing over');
  allowed = false;
  await running;
  assert.deepEqual(w.lease.target().control, owner);
  assert.equal(w.input.ready(w.command([click('One')], {by: connection})), null);
});

test('each code of ready, with nothing sent', async t => {
  const w = await world(t);
  const good = () => w.command([click('One'), type('Name', 'synthetic')]);
  const changed = (input, target = {}) => {
    const command = good();
    return {...command, target: {...command.target, ...target}, input: {...command.input, ...input}};
  };
  assert.equal(w.input.ready(good()), null);
  const cases = [
    ['unsupported', {...good(), action: 'browser.look'}],
    ['unsupported', {...good(), version: 1}],
    ['unsupported', changed({address: site + '/refused'})],
    ['invalid_input', changed({steps: [{op: 'type', role: 'textbox', name: 'Name'}]})],
    ['invalid_input', changed({steps: [type('Name', 'synthetic'), {...type('One', 'x'), role: 'button'}]})],
    ['invalid_input', changed({steps: [{...click('One'), text: 'x'}]})],
    ['not_found', changed({}, {id: 'tab_unknown'})],
    ['not_found', {...good(), workspace: 'ws_other'}],
    ['not_found', {...good(), requester: {...owner, account: 'account_other'}}],
    ['stale_revision', changed({}, {revision: 2})],
    ['stale_revision', changed({address: site + '/other'})]
  ];
  for (const [code, command] of cases) {
    assert.equal(w.input.ready(command), code, JSON.stringify(command.input.steps));
    const result = await w.input.perform(command, {may: yes});
    assert.deepEqual([result.outcome, result.proof], ['failed', null]);
  }
  assert.equal(w.lease.target().generation, 1, 'ready and a refused perform change nothing');
  w.lease.takeover({...connection, operation: 'op_other'});
  assert.equal(w.input.ready(good()), 'stale_revision');
  const gone = good();
  await w.page.close();
  assert.equal(w.input.ready(gone), 'not_found');
  const result = await w.input.perform(gone, {may: yes});
  assert.deepEqual([result.outcome, result.proof, result.evidence], ['failed', null, null]);
  assert.deepEqual(w.sent, []);
});

test('a lost answer of the browser makes perform throw and sends nothing more', async t => {
  for (const lose of [() => new Promise(() => {}), () => Promise.reject(new Error('lost'))]) {
    // The browser gets the input, and only its answer is lost.
    const w = await world(t, '/form', {times: {sentMs: 500}, send: (method, params, go) => go().then(lose)});
    await assert.rejects(w.input.perform(w.command([click('One'), click('Two')]), {may: yes}));
    await pause(500);
    assert.equal(w.sent.length, 3);
    assert.deepEqual(w.clicks(), ['One']);
    assert.deepEqual(w.lease.target().control, owner);
  }
});

test('nothing sent means proof null', async t => {
  const w = await world(t);
  const result = await w.input.perform(w.command([click('One')]), {may: no});
  assert.equal(result.outcome, 'stopped');
  assert.equal(result.proof, null);
  assert.equal(count(result), 0);
  assert.deepEqual(w.sent, []);
});

test('after a click that navigated to an ordinary page, a new command of the same connection that names the new address and generation is accepted by ready', async t => {
  const w = await world(t, '/first');
  await w.input.perform(w.command([click('Go'), click('After')], {by: connection}), {may: yes});
  await w.page.getByRole('button', {name: 'After'}).waitFor();
  const next = w.command([click('After')], {by: connection});
  assert.equal(next.input.address, site + '/next');
  assert.equal(w.input.ready(next), null);
});

test('a look that ends after stepMs ends the step and nothing is sent', async t => {
  // Each of the two calls stays inside the 250 ms of one call, and together they pass stepMs.
  const late = async answer => { await pause(200); return answer; };
  const slow = page => ({getByRole: (...args) => {
    const control = page.getByRole(...args);
    return {count: () => control.count().then(late), isVisible: () => control.isVisible(),
      isEnabled: options => control.isEnabled(options), evaluate: (...rest) => control.evaluate(...rest).then(late)};
  }});
  const w = await world(t, '/form', {times: {stepMs: 300}, page: slow});
  const result = await w.input.perform(w.command([click('One')]), {may: yes});
  await pause(200);
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.record, []);
  assert.deepEqual([result.outcome, result.proof], ['failed', null]);
});

test('the same REF with its keys in another order is the same holder for ready', async t => {
  const w = await world(t, '/form', {actor: {account: owner.account, id: owner.id, kind: owner.kind}});
  assert.equal(w.input.ready(w.command([click('One')])), null);
});

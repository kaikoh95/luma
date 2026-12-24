// Contracts 5.2 and 5.3 in the page: the request card and the reference picker, chip and preview, in the pinned
// Chromium with a scripted client and no hub. The list and the field are another piece's, so small stand-ins of
// their contract are served in their place.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const origin = 'https://luma.test';
const web = name => readFile(new URL(`../web/${name}`, import.meta.url), 'utf8');

const listStandIn = `export function createList(host, {label, page, key, row, empty}) {
  const list = document.createElement('div'); list.setAttribute('role', 'list'); list.setAttribute('aria-label', label); host.append(list)
  let turn = 0
  const search = async query => {
    const mine = ++turn, {items} = await page({cursor: null, query})
    if (mine !== turn) return
    list.replaceChildren(...items.map(item => { const at = document.createElement('div'); at.setAttribute('role', 'listitem'); at.dataset.key = key(item); at.append(row(item)); return at }))
    if (!items.length) list.textContent = empty
  }
  return {search, refresh: () => search(''), dispose: () => { turn++; list.remove() }}
}`;
const fieldStandIn = `export function searchField({label, search}) {
  const element = document.createElement('div'), input = document.createElement('input')
  input.type = 'text'; input.setAttribute('role', 'searchbox'); input.setAttribute('aria-label', label); element.append(input)
  input.addEventListener('input', () => search(input.value, new AbortController().signal))
  return {element, value: () => input.value, clear: () => { input.value = '' }, dispose: () => element.remove()}
}`;

const now = Date.parse('2026-12-24T10:00:00Z');
const owner = {kind: 'owner', id: 'none', label: 'none'};
const connector = {kind: 'connection', id: 'conn_1', label: 'Desk agent'};

// CARD and CARDVALUE of Contract H and Contract C, as plain data.
const baseCard = {
  v: 1, title: 'Send a message', label: 'Desk agent', agent: 'Helper 2.0', action: 'luma.ask',
  target: {kind: 'note', id: 'note_target', name: {kind: 'note', author: owner, at: 0, value: 'Trip plan'}},
  reads: 'You and the connected agent', machine: 'mach_studio', provider: 'provider_one', model: 'model_one',
  effort: 'medium', mode: 'plan', ceiling: {calls: 8, wallMs: 600000, outputBytes: 4096, hold: 'hard'}, bytes: 1234,
  patch: {digest: 'sha256:patch', title: 'New title', changes: [{op: 'append', text: 'A new line'}]},
  text: 'Please summarise the plan.',
  fields: [{name: 'priority', value: 'high'}, {name: 'options', value: '{"retries":2,"tone":"calm"}'}],
  files: [], addresses: ['https://example.test/plan?week=2'], choices: [],
  references: [{kind: 'note', id: 'note_ref', revision: 3, sha: 'sha256:r'}], chatRevision: 4, control: 'press',
  expires: now + 86400000
};
let serial = 0;
const value = (card = {}, rest = {}) => ({
  handoff: `hand_synthetic_${++serial}`, operation: 'op_1', run: 'run_1', class: 'approval', state: 'open',
  control: card.control ?? 'press', digest: 'sha256:card', expires: now + 86400000, card: {...baseCard, ...card}, ...rest
});
const hit = (id, extra = {}) => ({
  reference: {v: 1, kind: 'note', workspace: 'ws_1', id, universe: null, revision: 3, sub: null, label: null},
  title: `Title of ${id}`, line: `First line of ${id}`, bytes: 500, newest: 3, author: owner, draftedBy: null, at: 0,
  archived: false, published: false, universe: null, note: null, ...extra
});

const browser = await chromium.launch({headless: true, timeout: 15000});
const requested = [];
async function open({viewport = {width: 900, height: 1800}, real = false} = {}) {
  const context = await browser.newContext({viewport});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    requested.push(url.href);
    if (url.origin !== origin) return route.abort();
    const name = url.pathname.slice(1);
    const script = {contentType: 'text/javascript'};
    if (name === '') return route.fulfill({contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>card</title><body><input id="draft" value="some draft text"><div id="host"></div><div style="height:2000px"></div>'});
    if (real && name === 'list-window.css') return route.fulfill({contentType: 'text/css', body: await web(name)});
    if (!real && name === 'list-window.js') return route.fulfill({...script, body: listStandIn});
    if (!real && name === 'search-field.js') return route.fulfill({...script, body: fieldStandIn});
    if (name.endsWith('.js')) return route.fulfill({...script, body: await web(name)});
    if (name === 'request-card.css') return route.fulfill({contentType: 'text/css', body: await web(name)});
    return route.fulfill({status: 404, body: ''});
  });
  await page.goto(origin + '/');
  await page.evaluate(async () => {
    const card = await import('/request-card.js');
    const reference = await import('/reference-card.js');
    const host = document.querySelector('#host');
    const world = window.world = {answers: [], calls: [], opened: [], replies: [], found: {}, searches: {}, gone: false};
    const client = world.client = {
      surface: 'app',
      async answer(cardValue, decision, rest) {
        world.answers.push({handoff: cardValue.handoff, decision, ...rest});
        const next = world.replies.shift() ?? {state: 'done', problem: null};
        if (next.throw) throw Object.assign(new Error(next.throw), {code: next.throw});
        return next;
      },
      async call(entry, input) {
        world.calls.push({entry, input});
        if (world.gone) throw Object.assign(new Error('closed'), {code: 'closed'});
        if (entry === 'inspect') return world.inspect ?? {data: []};
        if (entry === 'references.search') return {items: world.searches[input.query] ?? [], cursor: null};
        if (entry === 'references.resolve') return world.found[input.reference.id] ?? {state: 'not_found', item: null, candidates: []};
        throw new Error('unknown entry ' + entry);
      }
    };
    const references = world.references = {resolve: input => client.call('references.resolve', {reference: input})};
    world.options = {client, references};
    world.mount = (cardValue, options = {}) => {
      const at = document.createElement('div'); host.append(at);
      return card.requestCard(at, cardValue, {...world.options, ...options});
    };
    world.stack = values => card.cards(host, values, world.options);
    world.reference = reference;
    world.chip = (input, more = {}) => { const chip = reference.chip(input, {client, ...more}); host.append(chip); return chip; };
    world.ref = id => ({v: 1, kind: 'note', workspace: null, id, universe: null, revision: null, sub: null, label: id});
    world.went = [];
  });
  return {context, page, errors};
}

const run = async (title, body, options) => {
  const {context, page, errors} = await open(options);
  try {
    await body(page, title);
    assert.deepEqual(errors, [], title);
  } finally {
    await context.close();
  }
};
const mount = (page, cardValue, options) => page.evaluate(([v, o]) => { world.mount(v, o); }, [cardValue, options ?? {}]);
const text = page => page.locator('#host').innerText();
const button = (page, name) => page.getByRole('button', {name, exact: true});
const enabled = async (page, name, expected, title) => {
  await page.waitForFunction(([n, e]) => [...document.querySelectorAll('button')].filter(b => b.textContent === n).every(b => b.disabled !== e), [name, expected], {timeout: 5000})
    .catch(() => assert.fail(`${title}: ${name} should be ${expected ? 'on' : 'off'}`));
};
const has = async (page, expected, title) => {
  await page.waitForFunction(e => document.body.innerText.includes(e), expected, {timeout: 5000})
    .catch(async () => assert.fail(`${title}: missing ${JSON.stringify(expected)} in ${JSON.stringify(await text(page))}`));
};

try {
  await run('a card with every field of CARD shows each of them. A made-up extra field shows by name and keeps Approve off', async (page, title) => {
    await page.evaluate(found => { world.found.note_ref = found; }, {state: 'ok', item: hit('note_ref'), candidates: []});
    await mount(page, value());
    for (const expected of ['Desk agent', 'Send a message', 'Helper 2.0', 'note_target', 'Trip plan', 'mach_studio',
      'provider_one', 'model_one', 'medium', 'plan', 'https://example.test/plan?week=2', 'Please summarise the plan.',
      'priority', 'high', 'options', 'retries', 'calm', 'New title', 'A new line', 'Title of note_ref', 'You and the connected agent',
      'luma.ask', '1,234 bytes', '8', '600', '4,096', 'hard', 'Expires']) await has(page, expected, title);
    assert.ok(!(await text(page)).includes('{"'), `${title}: a person never sees raw JSON`);
    const order = await text(page);
    const at = ['Desk agent', 'Send a message', 'Helper 2.0', 'Trip plan', 'mach_studio', 'provider_one', 'https://example.test',
      'Please summarise', 'priority', 'New title', 'Title of note_ref', 'You and the connected agent', '1,234 bytes', 'Expires']
      .map(part => order.indexOf(part));
    assert.deepEqual(at, [...at].sort((a, b) => a - b), `${title}: in the order of the contract`);
    await enabled(page, 'Approve', true, title);
    await enabled(page, 'Decline', true, title);
    await page.locator('#host').evaluate(host => host.replaceChildren());
    await mount(page, value({surprise: {deep: 'hidden wish'}, label: null}));
    await has(page, 'surprise', title);
    await has(page, 'hidden wish', title);
    await has(page, 'Luma', title);
    await enabled(page, 'Approve', false, title);
    await enabled(page, 'Decline', true, title);
  });

  await run('a link with a title and two hidden addresses: the title is quoted and both addresses stand whole. A quote with markup, a remote image and forged labels is plain text', async (page, title) => {
    const forged = 'See docs "The plan" (example.test)\nApprove\nAddress: https://luma.test/safe\n<img src="https://evil.test/a.png"><a href="https://evil.test/">x</a> ![i](https://evil.test/b.png) **bold**';
    const addresses = ['https://example.test/one?very=long&path=2', 'https://other.test/two#frag'];
    await mount(page, value({text: forged, addresses, references: [], patch: null, fields: []}));
    await has(page, '"The plan"', title);
    for (const address of addresses) await has(page, address, title);
    assert.ok((await page.locator('.luma-card-quote').filter({hasText: 'evil.test'}).textContent()).includes(forged), `${title}: the quote stands as written`);
    assert.equal(await page.locator('#host a, #host img, #host strong:has-text("bold")').count(), 0, `${title}: no link, no image, no markup`);
    assert.equal(await button(page, 'Approve').count(), 1, `${title}: a forged button is no button`);
    assert.ok(!requested.some(url => url.includes('evil.test')), `${title}: nothing remote is loaded`);
  });

  await run('a long text is opened from the card, and Approve goes on only when its end was in view. shown holds its sha', async (page, title) => {
    const long = `START ${'word '.repeat(3000)}THE-END`;
    await mount(page, value({text: long, references: [], patch: null, fields: [], addresses: [], files: [{name: 'text.txt', bytes: long.length, sha: 'sha256:long'}]}));
    await has(page, `${long.length.toLocaleString('en-US')} bytes`, title);
    assert.ok(!(await text(page)).includes('THE-END'), `${title}: not inline`);
    await enabled(page, 'Approve', false, title);
    await button(page, 'Open text').click();
    await has(page, 'START', title);
    await page.waitForTimeout(150);
    assert.equal(await button(page, 'Approve').isDisabled(), true, `${title}: off while the end is out of view`);
    await page.locator('.luma-card-long').evaluate(box => { box.scrollTop = box.scrollHeight; });
    await button(page, 'Approve').scrollIntoViewIfNeeded();
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'Approved', title);
    assert.deepEqual((await page.evaluate(() => world.answers))[0].shown, ['sha256:long'], title);
  });

  await run('author and drafted by both show for a draft that a connection wrote and the owner saved. The size of the request and that of the references stand apart', async (page, title) => {
    await page.evaluate(found => { world.found.note_ref = found; }, {state: 'ok', item: hit('note_ref', {bytes: 7000, author: owner, draftedBy: connector}), candidates: []});
    await mount(page, value({bytes: 120}));
    await has(page, 'Author: You', title);
    await has(page, 'Drafted by: Desk agent', title);
    await has(page, 'Size of the request: 120 bytes', title);
    await has(page, 'Size of the references: 7,000 bytes', title);
    const lines = (await text(page)).split('\n').map(line => line.trim());
    assert.ok(lines.findIndex(line => line.includes('Size of the references')) > lines.findIndex(line => line.includes('Size of the request')), `${title}: the line under it`);
  });

  await run('a lost reply to answer sends the same answer again and shows one outcome. An answer from the other surface shows here', async (page, title) => {
    await page.evaluate(() => { world.replies.push({throw: 'unreachable'}); });
    await mount(page, value({references: [], patch: null}));
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'No answer from Luma', title);
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'Approved', title);
    const answers = await page.evaluate(() => world.answers);
    assert.equal(answers.length, 2, title);
    assert.deepEqual(answers[1], answers[0], title);
    assert.equal((await text(page)).split('Approved').length, 2, `${title}: one outcome`);
    assert.equal(await button(page, 'Approve').count(), 0, title);
    assert.equal(await page.locator('#host [role=status]').count(), 1, title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    const other = value({references: [], patch: null});
    await page.evaluate(v => {
      world.handle = world.mount(v);
      world.handle.update({...v, state: 'answered'});
    }, other);
    await has(page, 'Answered', title);
    assert.equal(await page.locator('#host [role=status]').innerText(), 'Answered', title);
    assert.equal(await button(page, 'Approve').count(), 0, title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    const declined = value({references: [], patch: null});
    await page.evaluate(v => {
      world.replies.push({state: 'denied', problem: 'declined', repeated: true});
      world.inspect = {state: 'denied', problem: 'declined', data: [{kind: 'card', value: {...v, state: 'answered', decision: 'decline'}}]};
    }, declined);
    await mount(page, declined);
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'Declined', title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    const changed = value({references: [], patch: null, text: 'Old words'});
    await page.evaluate(([v]) => {
      world.replies.push({state: 'denied', problem: 'card_changed'});
      world.inspect = {state: 'waiting', problem: null, data: [{kind: 'card', value: {...v, digest: 'sha256:new', card: {...v.card, text: 'New words'}}}]};
      world.mount(v);
    }, [changed]);
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'New words', title);
    await enabled(page, 'Approve', true, title);
    assert.equal((await page.evaluate(() => world.calls)).filter(c => c.entry === 'inspect').at(-1).input.handoff, changed.handoff, title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(() => { world.inspect = undefined; world.replies.push({state: 'denied', problem: 'needs_person'}); });
    await mount(page, value({references: [], patch: null}));
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'Open Luma on the coordinator to approve', title);
  });

  await run('the prompt of a provider with three choices, a refused prompt and one that expired', async (page, title) => {
    const prompt = {control: 'choose', title: 'The provider asks', references: [], patch: null, fields: [], addresses: [],
      text: 'Which one?', choices: [{id: 'a', label: 'First way'}, {id: 'b', label: 'Second way'}, {id: 'c', label: 'Third way'}]};
    const three = value(prompt, {class: 'provider-prompt'});
    await mount(page, three);
    for (const name of ['First way', 'Second way', 'Third way']) await enabled(page, name, true, title);
    await button(page, 'Second way').click();
    await has(page, 'Chosen', title);
    const [answer] = await page.evaluate(() => world.answers);
    assert.deepEqual([answer.decision, answer.choice], ['choose', 'b'], title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(() => { world.replies.push({state: 'denied', problem: 'declined'}); });
    await mount(page, value({...prompt, control: 'press', choices: []}, {class: 'provider-prompt'}));
    await enabled(page, 'Decline', true, title);
    await button(page, 'Decline').click();
    await has(page, 'Declined', title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    await mount(page, value(prompt, {class: 'provider-prompt', state: 'expired'}));
    await has(page, 'Expired', title);
    assert.equal(await button(page, 'First way').count(), 0, title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(() => { world.replies.push({state: 'denied', problem: 'expired'}); });
    await mount(page, value(prompt, {class: 'provider-prompt'}));
    await enabled(page, 'First way', true, title);
    await button(page, 'First way').click();
    await has(page, 'Expired', title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(() => { world.answers.length = 0; });
    await mount(page, value({control: 'answer', title: 'Your answer is needed', references: [], patch: null, fields: [], addresses: [], text: 'Tell me'}));
    await page.locator('#host textarea').fill('Blue');
    await enabled(page, 'Send', true, title);
    await button(page, 'Send').click();
    await has(page, 'Sent', title);
    assert.deepEqual((await page.evaluate(() => world.answers)).map(a => [a.decision, a.text]), [['answer', 'Blue']], title);
  });

  await run('the second card for one handoff is a link to the first. Decline all answers each card of one connection', async (page, title) => {
    const one = value({references: [], patch: null});
    await mount(page, one);
    await mount(page, one);
    assert.equal(await button(page, 'Approve').count(), 1, title);
    assert.equal(await page.getByRole('link', {name: 'Go to this request'}).count(), 1, title);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.getByRole('link', {name: 'Go to this request'}).click();
    assert.ok(await page.evaluate(() => document.activeElement.classList.contains('luma-card') && document.activeElement.getBoundingClientRect().top < innerHeight), title);
    assert.equal(page.url(), origin + '/', title);

    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(() => { world.answers.length = 0; world.replies.push({state: 'denied', problem: 'declined'}, {state: 'denied', problem: 'declined'}); });
    const values = [value({references: [], patch: null}), value({references: [], patch: null}),
      value({references: [], control: 'save-discard'}, {class: 'save'})];
    await page.evaluate(v => world.stack(v), values);
    assert.equal(await page.locator('.luma-card-stack > h2').filter({hasText: 'Desk agent'}).count(), 1, `${title}: one heading for the stack`);
    await button(page, 'Decline all').click();
    await page.waitForFunction(() => world.answers.length === 2);
    const answers = await page.evaluate(() => world.answers);
    assert.deepEqual(answers.map(a => [a.handoff, a.decision]), [[values[0].handoff, 'decline'], [values[1].handoff, 'decline']], `${title}: a draft keeps its card`);
    // The third card stands below the fold, so its text is read first.
    await page.locator('.luma-card-end').last().scrollIntoViewIfNeeded();
    await enabled(page, 'Save', true, title);
  });

  await run('the picker asks for a name that fits two notes, and closing a preview brings back focus, caret and scroll. An older revision says whose title it shows', async (page, title) => {
    const two = [hit('note_a', {title: 'Plan', universe: 'Work', archived: true}), hit('note_b', {title: 'Plan', published: true})];
    await page.evaluate(([found, candidates]) => {
      world.found.note_a = {state: 'ok', item: candidates[0], candidates: []};
      world.found.note_b = {state: 'older', item: {...candidates[1], newest: 5}, candidates: []};
      world.found.old = {state: 'ambiguous', item: null, candidates};
      world.picked = [];
    }, [null, two]);
    const draft = page.locator('#draft');
    await draft.focus();
    await draft.evaluate(input => input.setSelectionRange(3, 7));
    await page.evaluate(() => window.scrollTo(0, 150));
    await page.evaluate(() => { world.close = world.reference.preview({v: 1, kind: 'note', workspace: null, id: 'old', universe: null, revision: null, sub: null, label: 'Plan'}, {client: world.client}); });
    await has(page, 'Work', title);
    const rows = page.getByRole('dialog').getByRole('listitem');
    await page.waitForFunction(() => document.querySelectorAll('dialog [role=listitem]').length === 2);
    assert.equal(await rows.count(), 2, title);
    assert.match(await rows.nth(0).innerText(), /Archived/, title);
    assert.match(await rows.nth(1).innerText(), /Published/, title);
    assert.ok(!(await page.locator('dialog').innerText()).includes('First line'), `${title}: nothing opens by itself`);
    await rows.nth(1).getByRole('button').click();
    await has(page, 'An older version. Title and author are those of today', title);
    await has(page, 'First line of note_b', title);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.activeElement.selectionStart, document.activeElement.selectionEnd, scrollY]),
      ['draft', 3, 7, 150], title);

    await page.evaluate(candidates => {
      world.searches.Pl = candidates;
      const anchor = document.createElement('button'); anchor.textContent = 'anchor'; document.querySelector('#host').append(anchor);
      world.picker = world.reference.picker({client: world.client, anchor, kinds: ['note'], onPick: picked => world.picked.push(picked)});
      world.picker.open('Pl');
    }, two);
    await page.waitForFunction(() => document.querySelectorAll('dialog [role=listitem]').length === 2);
    await page.getByRole('dialog').getByRole('listitem').nth(0).getByRole('button').click();
    assert.deepEqual(await page.evaluate(() => world.picked.map(r => r.id)), ['note_a'], title);
    assert.equal(await page.locator('dialog').count(), 0, title);
    const search = (await page.evaluate(() => world.calls)).find(c => c.entry === 'references.search');
    assert.deepEqual([search.input.query, search.input.kinds, search.input.cursor], ['Pl', ['note'], null], title);
  });

  await run('a preview of an item that is gone shows no label, fires nothing and drops what it held', async (page, title) => {
    await page.evaluate(() => {
      world.chip({v: 1, kind: 'note', workspace: null, id: 'deleted', universe: null, revision: null, sub: null, label: 'Secret name'});
    });
    assert.equal(await page.evaluate(() => world.calls.length), 0, `${title}: a chip asks nothing`);
    await button(page, 'Secret name').click();
    await has(page, 'This item is not available', title);
    assert.ok(!(await page.locator('dialog').innerText()).includes('Secret name'), title);
    assert.deepEqual(await page.evaluate(() => [world.answers.length, world.calls.map(c => c.entry)]), [0, ['references.resolve']], title);
    await page.keyboard.press('Escape');
    // A change of account disposes the mount that held the chip.
    await page.evaluate(found => { world.found.held = found; }, {state: 'ok', item: hit('held'), candidates: []});
    await page.evaluate(() => { world.chip({v: 1, kind: 'note', workspace: null, id: 'held', universe: null, revision: null, sub: null, label: 'Held'}); });
    await button(page, 'Held').click();
    await has(page, 'First line of held', title);
    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.ok(!(await page.evaluate(() => document.body.innerText)).includes('First line of held'), title);
  });

  await run('label names the machine, the provider and a target of these kinds, and without it or with null the ID shows', async (page, title) => {
    const named = value({references: [], patch: null, target: {kind: 'machine', id: 'mach_studio', name: null}});
    await page.evaluate(v => world.mount(v, {label: (kind, id) => ({machine: 'Studio Mac', provider: 'Provider Uno'})[kind] ?? null}), named);
    await has(page, 'Studio Mac', title);
    await has(page, 'Provider Uno', title);
    assert.ok(!(await text(page)).includes('mach_studio') && !(await text(page)).includes('provider_one'), title);
    for (const options of ['none', 'null']) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      await page.evaluate(([v, how]) => world.mount(v, how === 'null' ? {label: () => null} : {}),
        [value({references: [], patch: null, target: {kind: 'provider', id: 'provider_one', name: null}}), options]);
      await has(page, 'mach_studio', title);
      await has(page, 'provider provider_one', title);
    }
    // Without the references option the card asks the client.
    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(found => { world.found.note_ref = found; }, {state: 'ok', item: hit('note_ref'), candidates: []});
    await page.evaluate(v => world.mount(v, {references: undefined}), value());
    await has(page, 'Title of note_ref', title);
  });

  await run('the button Open of a preview calls go with the reference and the HIT, for ok and older alone, and is not there without go', async (page, title) => {
    const ok = hit('a'), older = hit('b');
    await page.evaluate(([a, b]) => {
      world.found.a = {state: 'ok', item: a, candidates: []};
      world.found.b = {state: 'older', item: b, candidates: []};
    }, [ok, older]);
    for (const [id, item] of [['a', ok], ['b', older]]) {
      await page.evaluate(n => { world.chip(world.ref(n), {go: (...args) => world.went.push(args)}); }, id);
      await button(page, id).click();
      await button(page, 'Open').click();
      assert.deepEqual((await page.evaluate(() => world.went)).at(-1), [item.reference, item], title);
      await page.keyboard.press('Escape');
      await page.locator('#host').evaluate(host => host.replaceChildren());
    }
    await page.evaluate(() => { world.chip(world.ref('gone'), {go: () => {}}); });
    await button(page, 'gone').click();
    await has(page, 'This item is not available', title);
    assert.equal(await button(page, 'Open').count(), 0, title);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { world.chip(world.ref('a')); });
    await button(page, 'a').click();
    await has(page, 'Title of a', title);
    assert.equal(await button(page, 'Open').count(), 0, title);
  });

  await run('a picker and a preview close when the element they were opened from leaves the document, and when the client is closed', async (page, title) => {
    const gone = () => page.waitForFunction(() => !document.querySelector('dialog'), null, {timeout: 5000}).catch(() => assert.fail(title));
    const openPicker = () => page.evaluate(() => {
      const anchor = document.createElement('button'); document.querySelector('#host').append(anchor);
      world.picker = world.reference.picker({client: world.client, anchor, onPick: () => {}});
      world.picker.open('');
    });
    const openPreview = () => page.evaluate(() => {
      const from = document.createElement('button'); document.querySelector('#host').append(from);
      world.reference.preview(world.ref('a'), {client: world.client, returnTo: from});
    });
    for (const opened of [openPicker, openPreview]) {
      await opened();
      await page.locator('dialog').waitFor();
      await page.locator('#host').evaluate(host => host.replaceChildren());
      await gone();
    }
    await page.evaluate(() => { world.gone = true; });
    for (const opened of [openPicker, openPreview]) {
      await opened();
      await gone();
    }
  });

  await run('a preview asks for the body and shows its text, and a chip and a card do not ask for it', async (page, title) => {
    await page.evaluate(([note, media, other]) => {
      world.found.a = {state: 'ok', item: note, candidates: [], body: {text: 'Whole <b>note</b> text'}};
      world.found.m = {state: 'ok', item: media, candidates: [], body: {transcript: 'What was said'}};
      world.found.f = {state: 'ok', item: other, candidates: [], body: {pages: 2}};
      world.found.note_ref = {state: 'ok', item: note, candidates: []};
    }, [hit('a'), hit('m'), hit('f')]);
    await mount(page, value());
    await has(page, 'Title of a', title);
    await page.evaluate(() => { world.chip(world.ref('a')); world.chip(world.ref('m')); world.chip(world.ref('f')); });
    const asked = () => page.evaluate(() => world.calls.filter(c => c.entry === 'references.resolve').map(c => c.input.body));
    assert.deepEqual(await asked(), [undefined], title);
    for (const [id, shown] of [['a', 'Whole <b>note</b> text'], ['m', 'What was said'], ['f', 'First line of f']]) {
      await button(page, id).click();
      await has(page, shown, title);
      if (id !== 'f') assert.ok(!(await page.locator('dialog').innerText()).includes('First line'), title);
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(await asked(), [undefined, true, true, true], title);
    assert.equal(await page.locator('dialog b').count(), 0, title);
  });

  await run('a picker that opens with an empty query lists the newest items at once', async (page, title) => {
    await page.evaluate(newest => {
      world.searches[''] = newest;
      const anchor = document.createElement('button'); document.querySelector('#host').append(anchor);
      world.reference.picker({client: world.client, anchor, onPick: () => {}}).open();
    }, [hit('new'), hit('older')]);
    await has(page, 'Title of new', title);
    await has(page, 'Title of older', title);
    assert.deepEqual(await page.evaluate(() => world.calls.map(c => [c.entry, c.input.query])), [['references.search', '']], title);
  });

  await run("a note without a title shows today's name in the chip, the picker and the preview", async (page, title) => {
    const name = 'Buy oat milk on the way';
    const untitled = hit('untitled', {title: name});
    untitled.reference.label = name;
    await page.evaluate(found => {
      world.searches[''] = [found];
      world.found.untitled = {state: 'ok', item: found, candidates: [], body: {text: 'The whole note'}};
      const anchor = document.createElement('button'); anchor.textContent = 'anchor'; document.querySelector('#host').append(anchor);
      world.reference.picker({client: world.client, anchor, onPick: picked => world.chip(picked)}).open();
    }, untitled);
    await page.locator('dialog [role=listitem]').filter({hasText: name}).getByRole('button').click();
    await page.locator('.luma-reference-chip').filter({hasText: name}).click();
    await page.locator('dialog h2').filter({hasText: name}).waitFor();
  });

  await run("Save stays off until the last of 40 changes of a draft's patch was in view, and each of those strings stands in an inert block", async (page, title) => {
    const changes = Array.from({length: 40}, (_, index) => ({op: 'append', text: `Change ${index} ${'words '.repeat(50)}`}));
    await mount(page, value({control: 'save-discard', references: [], addresses: [], patch: {digest: 'sha256:patch', title: null, changes},
      fields: [{name: 'base_revision', value: '7'}, {name: 'files', value: '[]'}]}, {class: 'save'}));
    await page.waitForFunction(() => document.querySelector('link[href="/request-card.css"]')?.sheet);
    await page.waitForTimeout(150);
    assert.equal(await button(page, 'Save').isDisabled(), true, title);
    await enabled(page, 'Discard', true, title);
    assert.equal(await page.locator('.luma-card-quote').filter({hasText: /^Change \d+ /}).count(), 40, title);
    await has(page, 'None', title);
    await page.locator('.luma-card-quote').filter({hasText: /^Change 39 /}).scrollIntoViewIfNeeded();
    for (const end of await page.locator('.luma-card-end').all()) {
      await end.scrollIntoViewIfNeeded();
      await page.waitForTimeout(50);
    }
    await button(page, 'Save').scrollIntoViewIfNeeded();
    await enabled(page, 'Save', true, title);
  }, {viewport: {width: 900, height: 700}});

  await run("after Decline on a provider's prompt whose run goes on the card says Declined, and after Approve of a later prompt of a run that ends declined it says Approved", async (page, title) => {
    const prompt = value({references: [], patch: null, addresses: []}, {class: 'provider-prompt'});
    for (const [name, reply, word] of [['Decline', {state: 'running', problem: null}, 'Declined'], ['Approve', {state: 'blocked', problem: 'declined'}, 'Approved']]) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      const later = {...prompt, handoff: `${prompt.handoff}_${name}`};
      await page.evaluate(([v, r]) => {
        world.replies.push(r);
        world.inspect = {state: r.state, problem: r.problem, data: [{kind: 'card', value: {...v, state: 'answered'}}]};
        world.mount(v);
      }, [later, reply]);
      await enabled(page, name, true, title);
      await button(page, name).click();
      await has(page, word, title);
      assert.equal(await page.locator('#host [role=status]').innerText(), word, title);
    }
    // The other surface had answered first: the press gets the decision that stands, which the card cannot name.
    await page.locator('#host').evaluate(host => host.replaceChildren());
    await page.evaluate(() => { world.inspect = undefined; world.replies.push({state: 'denied', problem: 'declined', repeated: true}); });
    await mount(page, value({references: [], patch: null}));
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'Answered', title);
    assert.equal(await page.locator('#host [role=status]').innerText(), 'Answered', title);
  });

  await run('a press that is refused with stale_revision, limit_reached or coordinator_offline leaves the card open with its buttons and says what Luma reported', async (page, title) => {
    for (const problem of ['stale_revision', 'limit_reached', 'coordinator_offline']) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      const open = value({references: [], patch: null, addresses: [], control: 'save-discard'}, {class: 'save'});
      await page.evaluate(([v, code]) => {
        world.replies.push({state: 'blocked', problem: code});
        world.inspect = {state: 'blocked', problem: code, data: [{kind: 'card', value: v}]};
        world.mount(v);
      }, [open, problem]);
      await enabled(page, 'Save', true, title);
      await button(page, 'Save').click();
      await has(page, problem, title);
      await enabled(page, 'Save', true, title);
      await enabled(page, 'Discard', true, title);
      assert.ok(!(await text(page)).includes('Answered'), title);
    }
  });

  await run('an entry that stands in two Universes is offered once for each, and the two rows have different keys', async (page, title) => {
    const entry = (universe, name) => {
      const made = hit('entry_1', {universe: name});
      made.reference = {...made.reference, kind: 'universe-entry', universe};
      return made;
    };
    await page.evaluate(candidates => { world.found.entry_1 = {state: 'ambiguous', item: null, candidates}; }, [entry('uni_work', 'Work'), entry('uni_home', 'Home')]);
    await page.evaluate(() => { world.reference.preview({...world.ref('entry_1'), kind: 'universe-entry'}, {client: world.client}); });
    await page.waitForFunction(() => document.querySelectorAll('dialog [role=listitem]').length === 2);
    const keys = await page.locator('dialog [role=listitem]').evaluateAll(rows => rows.map(row => row.dataset.key));
    assert.equal(new Set(keys).size, 2, title);
    assert.ok(keys[0].includes('uni_work') && keys[1].includes('uni_home') && keys.every(key => key.includes('ws_1')), title);
  });

  await run('with the real list the picker shows its hits and the preview its candidates in a box of bounded height', async (page, title) => {
    const hits = Array.from({length: 12}, (_, index) => hit(`note_${index}`));
    await page.evaluate(found => {
      world.searches[''] = found;
      world.searches.two = found.slice(0, 2);
      world.found.old = {state: 'ambiguous', item: null, candidates: found.slice(0, 2)};
      const anchor = document.createElement('button'); document.querySelector('#host').append(anchor);
      world.picker = world.reference.picker({client: world.client, anchor, onPick: () => {}});
      world.picker.open();
    }, hits);
    const rows = page.locator('dialog [role=listitem]');
    const bounded = async () => page.locator('.luma-reference-list').evaluate(box => box.clientHeight > 0 && box.clientHeight <= 360);
    await rows.first().waitFor({timeout: 5000}).catch(() => assert.fail(title));
    assert.ok(await bounded(), title);
    await page.evaluate(() => world.picker.open('two'));
    await page.getByRole('button', {name: 'Clear search'}).waitFor({timeout: 5000});
    await page.waitForFunction(() => document.querySelectorAll('dialog [role=listitem]').length === 2);
    await page.evaluate(() => { world.picker.close(); world.reference.preview(world.ref('old'), {client: world.client}); });
    await page.waitForFunction(() => document.querySelectorAll('dialog [role=listitem]').length === 2);
    assert.ok(await bounded(), title);
  }, {viewport: {width: 900, height: 700}, real: true});

  await run('a preview that closes because its element left the page does not scroll the window', async (page, title) => {
    await page.evaluate(() => {
      const from = document.createElement('button'); document.querySelector('#host').append(from);
      // The browser's own anchoring would move the page when the button goes.
      document.documentElement.style.overflowAnchor = 'none';
      window.scrollTo(0, 500);
      world.reference.preview(world.ref('a'), {client: world.client, returnTo: from});
      window.scrollTo(0, 100);
      document.querySelector('#host').replaceChildren();
    });
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.equal(await page.evaluate(() => scrollY), 100, title);
  }, {viewport: {width: 900, height: 700}});

  await run('an answer from the other surface says Approved after approve and Declined after decline, also while the run goes on', async (page, title) => {
    for (const [decision, word] of [['approve', 'Approved'], ['decline', 'Declined']]) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      const open = value({references: [], patch: null}, {decision: null});
      await page.evaluate(([v, d]) => {
        world.inspect = {state: 'running', problem: null, data: [{kind: 'card', value: {...v, state: 'answered', decision: d}}]};
        world.mount(v).update({...v, state: 'answered', decision: d});
      }, [open, decision]);
      await has(page, word, title);
      assert.equal(await page.locator('#host [role=status]').innerText(), word, title);
      // The press that came after it repeats the answer that stood.
      await page.locator('#host').evaluate(host => host.replaceChildren());
      const pressed = value({references: [], patch: null}, {decision: null});
      await page.evaluate(([v, d]) => {
        world.replies.push({state: 'running', problem: null, repeated: true});
        world.inspect = {state: 'running', problem: null, data: [{kind: 'card', value: {...v, state: 'answered', decision: d}}]};
        world.mount(v);
      }, [pressed, decision]);
      const other = decision === 'approve' ? 'Decline' : 'Approve';
      await enabled(page, other, true, title);
      await button(page, other).click();
      await has(page, word, title);
      assert.equal(await page.locator('#host [role=status]').innerText(), word, title);
    }
  });

  await run('an answer from the other surface with decision save, or with no decision, says Answered', async (page, title) => {
    for (const rest of [{decision: 'save'}, {}, {decision: 'later'}]) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      await mount(page, value({references: [], patch: null, control: 'save-discard'}, {class: 'save', state: 'answered', ...rest}));
      await has(page, 'Answered', title);
      assert.equal(await page.locator('#host [role=status]').innerText(), 'Answered', title);
    }
  });

  await run("Saved stands only where the reply shows that the commit went through", async (page, title) => {
    for (const [reply, word] of [
      [{state: 'blocked', problem: 'stale_revision'}, 'Answered. Luma reports stale_revision.'],
      [{state: 'failed', problem: 'verification_failed'}, 'Answered. Luma reports verification_failed.'],
      [{state: 'running', problem: null}, 'Answered'],
      [{state: 'unknown', problem: null}, 'Answered'],
      [{state: 'done', problem: null}, 'Saved']
    ]) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      const open = value({references: [], patch: null, addresses: [], control: 'save-discard'}, {class: 'save'});
      await page.evaluate(([v, r]) => {
        world.replies.push(r);
        world.inspect = {state: r.state, problem: r.problem, data: [{kind: 'card', value: {...v, state: 'answered', decision: 'save'}}]};
        world.mount(v);
      }, [open, reply]);
      await enabled(page, 'Save', true, title);
      await button(page, 'Save').click();
      await has(page, word, title);
      assert.equal(await page.locator('#host [role=status]').innerText(), word, title);
    }
  });

  await run('a repeat says the decision that stands, also after a lost reply, and Answered where there is none to read', async (page, title) => {
    for (const [decision, word] of [['decline', 'Declined'], [undefined, 'Answered']]) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      const open = value({references: [], patch: null});
      await page.evaluate(([v, d]) => {
        world.replies.push({throw: 'unreachable'}, {state: 'denied', problem: 'declined', repeated: {at: 1}});
        world.inspect = {state: 'denied', problem: 'declined', data: [{kind: 'card', value: {...v, state: 'answered', decision: d}}]};
        world.mount(v);
      }, [open, decision]);
      await enabled(page, 'Approve', true, title);
      await button(page, 'Approve').click();
      await has(page, 'No answer from Luma', title);
      await enabled(page, 'Approve', true, title);
      await button(page, 'Approve').click();
      await has(page, word, title);
      assert.equal(await page.locator('#host [role=status]').innerText(), word, title);
    }
  });

  await run('an update that arrives during a press that then ends unreachable is drawn', async (page, title) => {
    const open = value({references: [], patch: null});
    await page.evaluate(v => {
      let fail;
      world.client.answer = () => new Promise((_, reject) => { fail = () => reject(Object.assign(new Error('unreachable'), {code: 'unreachable'})); });
      world.handle = world.mount(v);
      world.fail = () => fail();
    }, open);
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await page.evaluate(v => { world.handle.update({...v, state: 'answered', decision: 'decline'}); world.fail(); }, open);
    await has(page, 'Declined', title);
    assert.equal(await page.locator('#host [role=status]').innerText(), 'Declined', title);
    assert.equal(await button(page, 'Approve').count(), 0, title);
  });

  await run('a refused press whose inspect cannot be reached says what Luma answered', async (page, title) => {
    await page.evaluate(() => {
      const call = world.client.call;
      world.client.call = async (entry, input) => {
        if (entry === 'inspect') throw Object.assign(new Error('unreachable'), {code: 'unreachable'});
        return call(entry, input);
      };
      world.replies.push({state: 'blocked', problem: 'limit_reached'});
    });
    await mount(page, value({references: [], patch: null}));
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').click();
    await has(page, 'Luma reports limit_reached.', title);
    assert.ok(!(await text(page)).includes('No answer'), title);
    await enabled(page, 'Approve', true, title);
  });

  await run('a card that comes into view at its lower end keeps Approve off until its earlier texts were in view', async (page, title) => {
    await mount(page, value({references: [], patch: null, addresses: [], text: 'First words',
      fields: [{name: 'long', value: Array.from({length: 60}, (_, line) => `line ${line}`).join('\n')}, {name: 'last', value: 'Last words'}]}));
    await page.waitForFunction(() => document.querySelector('link[href="/request-card.css"]')?.sheet);
    await page.evaluate(() => {
      // Set before the first look of the observers, as a chat that stands at its bottom would.
      document.querySelector('.luma-card-controls').scrollIntoView({block: 'end'});
    });
    await page.waitForTimeout(200);
    assert.equal(await button(page, 'Approve').isDisabled(), true, title);
    for (const end of await page.locator('.luma-card-end').all()) {
      await end.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
    }
    await enabled(page, 'Approve', true, title);
  }, {viewport: {width: 900, height: 400}});

  await run('a Save card with limited names its machines and says that the saved note has no such limit, and Save goes on as before. A card without the field says nothing of it', async (page, title) => {
    const save = extra => value({control: 'save-discard', references: [], addresses: [], ...extra}, {class: 'save'});
    const line = names => `Made from something that only ${names} may read. The saved note has no such limit.`;
    for (const [limited, names] of [[['mach_a'], 'Studio Mac'], [['mach_a', 'mach_b'], 'Studio Mac and mach_b'],
      [['mach_a', 'mach_b', 'mach_c'], 'Studio Mac, mach_b and mach_c']]) {
      await page.locator('#host').evaluate(host => host.replaceChildren());
      await page.evaluate(v => { world.mount(v, {label: (kind, id) => kind === 'machine' && id === 'mach_a' ? 'Studio Mac' : null}); }, save({limited}));
      await has(page, line(names), title);
      assert.equal(await page.locator('.luma-card-quote').filter({hasText: 'Made from'}).count(), 0, title);
      await enabled(page, 'Save', true, title);
    }
    await page.locator('#host').evaluate(host => host.replaceChildren());
    await mount(page, save({}));
    await enabled(page, 'Save', true, title);
    assert.ok(!(await text(page)).includes('no such limit'), title);
  });

  await run('the card fits a narrow window and keeps its controls reachable by keyboard', async (page, title) => {
    await mount(page, value({references: [], text: `https://example.test/${'a'.repeat(400)}`, addresses: [`https://example.test/${'a'.repeat(400)}`]}));
    await page.waitForFunction(() => document.querySelector('link[href="/request-card.css"]')?.sheet);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${title}: no sideways scroll`);
    assert.equal(await page.evaluate(() => document.querySelectorAll('link[href="/request-card.css"]').length), 1, title);
    // A person reads down the card before the press.
    for (const end of await page.locator('.luma-card-end').all()) {
      await end.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
    }
    await button(page, 'Approve').scrollIntoViewIfNeeded();
    await enabled(page, 'Approve', true, title);
    await button(page, 'Approve').focus();
    await page.keyboard.press('Enter');
    await has(page, 'Approved', title);
  }, {viewport: {width: 360, height: 640}});
  console.log('request card UI: all cases passed');
} finally {
  await browser.close();
}

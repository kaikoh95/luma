// Contract 5.2, requestCard: the rules that need no DOM. Values are plain data, copied from Contract H.
import test from 'node:test';
import assert from 'node:assert/strict';
import {approveOn, controlButtons, press, shownList, unknownFields} from '../web/request-card.js';

const card = {
  v: 1, title: 'Send a message', label: 'Desk agent', agent: 'agent', action: 'luma.ask',
  target: {kind: 'chat', id: 'chat_1', name: null}, reads: 'You', machine: 'mach_1', provider: 'p', model: 'm',
  effort: 'medium', mode: 'default', ceiling: {calls: 8, wallMs: 600000, outputBytes: 1000, hold: 'hard'}, bytes: 3,
  patch: null, text: 'Hi', fields: [], files: [{name: 'text.txt', bytes: 3000, sha: 'sha256:a'}], addresses: [],
  choices: [], references: [], chatRevision: 0, control: 'press', expires: 1
};

test('which fields of CARD are known, when Approve is on, what shown holds, and the words for each of the five controls. open sends no answer', async () => {
  assert.deepEqual(unknownFields(card), []);
  assert.deepEqual(unknownFields({...card, surprise: 1}), ['surprise']);

  const all = new Set(['text.txt']);
  assert.equal(approveOn(card, {ended: true, seen: all}), true);
  assert.equal(approveOn(card, {ended: false, seen: all}), false);
  assert.equal(approveOn(card, {ended: true, seen: new Set()}), false);
  assert.equal(approveOn({...card, surprise: 1}, {ended: true, seen: all}), false);

  assert.deepEqual(shownList(card, new Set()), []);
  assert.deepEqual(shownList(card, all), ['sha256:a']);
  const twice = {...card, files: [...card.files, {name: 'fields.a.txt', bytes: 3000, sha: 'sha256:a'}]};
  assert.deepEqual(shownList(twice, new Set(['text.txt', 'fields.a.txt'])), ['sha256:a']);

  const words = (control, choices = []) => controlButtons({...card, control, choices}).map(b => [b.decision, b.word]);
  assert.deepEqual(words('press'), [['approve', 'Approve'], ['decline', 'Decline']]);
  assert.deepEqual(words('save-discard'), [['save', 'Save'], ['discard', 'Discard']]);
  assert.deepEqual(words('choose', [{id: 'a', label: 'One'}, {id: 'b', label: 'Two'}]), [['choose', 'One'], ['choose', 'Two']]);
  assert.deepEqual(words('answer'), [['answer', 'Send']]);
  assert.deepEqual(words('open'), [['open', 'Open']]);
  assert.deepEqual(words('later'), []);

  const answered = [], opened = [];
  const client = {answer: async (...args) => { answered.push(args); return {state: 'done', problem: null}; }};
  const value = {handoff: 'hand_1', card: {...card, control: 'open'}};
  await press(value, 'open', {client, open: v => opened.push(v)});
  assert.deepEqual(opened, [value]);
  assert.equal(answered.length, 0);
  await press(value, 'approve', {client, shown: ['sha256:a']});
  assert.deepEqual(answered, [[value, 'approve', {choice: null, text: null, shown: ['sha256:a']}]]);
});

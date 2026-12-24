// The way back from a provider in a run (Contract M, BRIDGE).
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createBridge} from '../../hub/engine-bridge.js'
import {random} from '../support/clock.js'

const first = {pid: 101, path: '/synthetic/provider'}
const second = {pid: 102, path: '/synthetic/provider'}
const nobody = {ok: false, code: 'not_connected', at: null, entries: []}
const of = x => ({run: 'run_1', launch: 'launch_1', epoch: 1, connection: 'conn_a', ...x})
const bridge = () => createBridge({random: random('bridge')})
const found = (run, launch) => ({ok: true, run, launch})

test('A capability works for the first process that presents it and for no other', () => {
  const it = bridge()
  const {capability} = it.open(of())
  assert.deepEqual(it.find(capability, first), found('run_1', 'launch_1'))
  assert.deepEqual(it.find(capability, second), nobody)
  assert.deepEqual(it.find(capability, {pid: first.pid, path: '/synthetic/other'}), nobody)
  assert.deepEqual(it.find(capability, {...first}), found('run_1', 'launch_1'))
})

test('A process that cannot be identified binds no capability', () => {
  const it = bridge()
  const {capability} = it.open(of())
  assert.deepEqual(it.find(capability, null), nobody)
  assert.deepEqual(it.find(capability, second), found('run_1', 'launch_1'))
  assert.deepEqual(it.find(capability, null), nobody)
})

test('A capability ends with its launch while that of another launch goes on', () => {
  const it = bridge()
  const one = it.open(of()).capability
  const two = it.open(of({launch: 'launch_2'})).capability
  it.close({launch: 'launch_1'}, 'settled')
  assert.deepEqual(it.find(one, first), nobody)
  assert.deepEqual(it.find(two, first), found('run_1', 'launch_2'))
})

test('A run that ends closes every capability of it', () => {
  const it = bridge()
  const one = it.open(of()).capability
  const two = it.open(of({launch: 'launch_2'})).capability
  const other = it.open(of({run: 'run_2', launch: 'launch_3'})).capability
  assert.deepEqual(it.close({run: 'run_1'}, 'ended'), ['run_1'])
  assert.deepEqual(it.find(one, first), nobody)
  assert.deepEqual(it.find(two, first), nobody)
  assert.deepEqual(it.find(other, first), found('run_2', 'launch_3'))
})

test('A held connection closes the capabilities of its runs alone', () => {
  const it = bridge()
  const held = it.open(of()).capability
  const also = it.open(of({run: 'run_2', launch: 'launch_2'})).capability
  const free = it.open(of({run: 'run_3', launch: 'launch_3', connection: 'conn_b'})).capability
  assert.deepEqual(it.close({connection: 'conn_a'}, 'paused'), ['run_1', 'run_2'])
  assert.deepEqual(it.find(held, first), nobody)
  assert.deepEqual(it.find(also, first), nobody)
  assert.deepEqual(it.find(free, first), found('run_3', 'launch_3'))
})

test('A new epoch closes the capabilities of earlier epochs alone', () => {
  const it = bridge()
  const older = it.open(of()).capability
  const current = it.open(of({run: 'run_2', launch: 'launch_2', epoch: 2})).capability
  assert.deepEqual(it.close({epoch: 2}, 'epoch'), ['run_1'])
  assert.deepEqual(it.find(older, first), nobody)
  assert.deepEqual(it.find(current, first), found('run_2', 'launch_2'))
})

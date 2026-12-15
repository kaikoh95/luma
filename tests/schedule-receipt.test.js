import test from 'node:test'
import assert from 'node:assert/strict'
import {runReceipt} from '../web/usage-report.js'

const receipt=(values={},props={})=>runReceipt({elapsedMs:3753000,stepCount:38,usage:{
  calls:1,input:141,output:2,measured:1,missingUsage:0,external:1,unpriced:0,cost:.0398,...values},...props})

test('run receipts distinguish elapsed time, step count and known or estimated usage',()=>{
  assert.equal(receipt(),'1 hr 2 min · 38 steps · 143 tokens · ~$0.0398')
  assert.equal(receipt({external:0,measured:0,cost:0},{elapsedMs:2,stepCount:1}),'<1 s · 1 step · ~143 tokens · $0.00')
  assert.equal(receipt({calls:0},{elapsedMs:1000,stepCount:0}),'1 s · 0 steps · No recorded model calls')
  assert.equal(receipt({cost:1e-11},{elapsedMs:65000}),'1 min 5 s · 38 steps · 143 tokens · Under $0.000001')
})

test('incomplete receipts never present a missing price or missing tokens as zero',()=>{
  assert.match(receipt({unpriced:1}),/Cost unknown/)
  assert.match(receipt({input:0,output:0,missingUsage:1,unpriced:1}),/Tokens unknown · Cost unknown/)
  assert.match(receipt({calls:2,external:2,missingUsage:1,unpriced:1}),/143 \+ unknown tokens · ~\$0.0398 \+ unknown/)
  assert.match(receipt({input:'wrong'}),/Usage unavailable/)
  assert.match(receipt({cost:'wrong'}),/Cost unknown/)
  assert.equal(runReceipt({}), '')
})

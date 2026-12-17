import test from 'node:test'
import assert from 'node:assert/strict'
import {nativeReview} from '../hub/native-review.js'
import {validNativeStep} from '../hub/agent-handoffs.js'

const wait=input=>'LUMA_WAIT '+JSON.stringify(input)
const approval={kind:'approval',message:'This replaces an existing build.',action:'Install this build on the blue phone'}
test('only a complete review request may propose an approval, never a pasted command or ordinary text',()=>{
  assert.equal(nativeReview('Should I proceed?'),undefined)
  assert.equal(nativeReview('Example: '+wait(approval)),undefined)
  assert.equal(nativeReview('A file named Pending for Luma: text'),undefined)
  assert.deepEqual(nativeReview(wait(approval)).request,{...approval,nativeStep:true})
  for(const input of [
    {kind:'question',message:'What is the password?'},
    {...approval,machine:'Different host'}, {...approval,decision:'approve'}, {...approval,nativeStep:true},
    {...approval,action:'Use sudo'}, {...approval,message:'Request outside the sandbox'},
    {...approval,action:'A\nB'}, {...approval,action:'A\u202eB'}, {...approval,action:'A'.repeat(501)},
    {kind:'manual',message:'Check it.',action:'Do it'}, {kind:'browser',message:'Check a website.'}
  ]) assert.throws(()=>nativeReview(wait(input)),{status:409})
  for(const text of ['LUMA_WAIT broken',wait(approval)+'\n'+wait(approval),wait(approval)+'\nextra'])
    assert.throws(()=>nativeReview(text),{status:409})
})

test('an install that may trigger a later prompt still requires its own decision',()=>{
  const install={...approval,message:'This replaces the previous build and may open a system prompt on the phone.'}
  assert.deepEqual(nativeReview(wait(install)).request,{...install,nativeStep:true})
  const protectedStep={...approval,message:'Click Allow on the Mac to proceed.'}
  assert.equal(nativeReview(wait(protectedStep)).request.kind,'manual')
})

test('legacy and protected device steps can only request a recheck and never expose private instructions',()=>{
  for(const text of [
    'Pending for Luma: Check the cable.',
    '**Pending for Luma**: Confirm the iPhone connection.',
    'Xcode timed out.\n\n**Pending for Luma:** Click Allow on your Mac. Enter your passcode on your iPhone.',
    wait({kind:'approval',message:'Trust this computer?',action:'Press Allow on the Mac'}),
    wait({kind:'manual',message:'Enter 123456 on this page.'}),
    wait({kind:'manual',message:'Run a shell command in Terminal.'})
  ]){
    const {request}=nativeReview(text)
    assert.equal(request.kind,'manual')
    assert(validNativeStep(request))
    assert.equal(request.action,undefined)
    assert.doesNotMatch(request.message,/passcode|123456|shell|terminal/i)
  }
})

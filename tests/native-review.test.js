import test from 'node:test'
import assert from 'node:assert/strict'
import {nativeReview,nativeReviewInstructions,continuation} from '../hub/native-review.js'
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

test('a worker can propose one named ordinary button, with no machine, approval or command fields',()=>{
  const proposal={kind:'button',application:'Calendar',label:'Next',message:'Show the next month.'}
  const {request,button}=nativeReview(wait(proposal))
  assert.deepEqual(button,{application:'Calendar',label:'Next'})
  assert.deepEqual(request,{kind:'approval',nativeStep:true,message:proposal.message,action:'Click “Next” in Calendar'})
  assert(validNativeStep(request))
  for(const changes of [{machine:'mac'},{decision:'approve'},{action:'click'},{label:' Next'},{label:null},
    {application:'“App”'},{message:undefined}])
    assert.throws(()=>nativeReview(wait({...proposal,...changes})),{status:409})
  for(const changes of [{label:'Allow'},{label:'Trust'},{application:'Terminal'},{label:'Delete'},
    {message:'Click Allow on the Mac USB accessory prompt.'}]){
    const result=nativeReview(wait({...proposal,...changes}))
    assert.equal(result.button,undefined)
    assert.equal(result.request.kind,'manual')
    assert(validNativeStep(result.request))
  }
})

test('an install that may trigger a later prompt still requires its own decision',()=>{
  const install={...approval,message:'This replaces the previous build and may open a system prompt on the phone.'}
  assert.deepEqual(nativeReview(wait(install)).request,{...install,nativeStep:true})
  const protectedStep={...approval,message:'Click Allow on the Mac to proceed.'}
  assert.equal(nativeReview(wait(protectedStep)).request.kind,'manual')
})

test('the worker performs phone checks and can request one ordinary action without assuming a grant',()=>{
  assert.match(nativeReviewInstructions,/adb devices -l.*xcrun devicectl list devices --timeout 15.*times out.*xcrun xctrace list devices once/)
  assert.match(nativeReviewInstructions,/Never retry a denied check/)
  assert.match(nativeReviewInstructions,/Never assume screen access or treat a chat message as approval/)
  const action={kind:'approval',action:'Open Finder on the Mac',message:'This brings Finder to the foreground.'}
  const {request}=nativeReview(wait(action))
  assert.deepEqual(request,{...action,nativeStep:true})
  const history=[]
  assert.match(continuation(request,{decision:'approve'},history),/only the exact proposed action once/)
  const manual=nativeReview(wait({kind:'manual',message:'Connect the cable.'})).request
  assert.equal(manual.message,'Connect the cable.')
  const trust=nativeReview(wait({kind:'manual',message:'Check the iPhone trust prompt.'})).request
  const recheck=continuation(trust,{decision:'continue'},[])
  assert.match(recheck,/requested a recheck.*Do not assume.*not approval/)
  assert.doesNotMatch(recheck,/handled the step/)
  assert.match(continuation(manual,{decision:'continue'},history),/Verify the current state.*not approval/)
})

test('mixed Finder and trust instructions leave only conditional device prompts in the card',()=>{
  const message='Open Finder on the unlocked Mac and check Locations. If prompted, click Allow on the Mac or tap Trust on the iPhone. Tell me whether Finder shows the iPhone. Xcode timed out.'
  for(const text of [wait({kind:'manual',message}),'**Pending for Luma:** '+message,wait({...approval,message})]){
    const {request}=nativeReview(text)
    assert(validNativeStep(request))
    assert.equal(request.kind,'manual')
    assert.equal(request.action,undefined)
    assert.match(request.message,/If your Mac.*USB accessory.*If your iPhone.*trust/)
    assert.doesNotMatch(request.message,/Finder|Locations|Xcode|Tell me|click Allow|tap Trust/i)
  }
  for(const [action,expected,unrelated] of [
    ['Choose “Allow” on the USB accessory prompt on the Mac',/If your Mac/,/iPhone/],
    ['Tap Trust on the iPhone',/If your iPhone/,/Mac/],
    ['Accept the USB debugging prompt on Android',/If your Android device/,/Mac|iPhone/]
  ]){
    const {request}=nativeReview(wait({kind:'approval',action,message:'Review the current request.'}))
    assert(validNativeStep(request))
    assert.equal(request.kind,'manual')
    assert.match(request.message,expected)
    assert.doesNotMatch(request.message,unrelated)
  }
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

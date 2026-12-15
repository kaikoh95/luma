import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ownerScreens,sharedScreens,screenPath,parsePage,installerPath,installerPlatforms} from '../web/routes.js'
import {privateInstaller,onboardingPrompt,setupText} from '../web/tailscale-setup.js'

test('each dashboard destination has one page and no route can run actions',()=>{
  for(const s of ownerScreens){
    const path=screenPath(s)
    assert.deepEqual(parsePage(path),{page:'index',screen:s,linked:false})
    if(sharedScreens.includes(s)){
      assert.deepEqual(parsePage(path,true),{page:'peer',screen:s,linked:false})
      assert.deepEqual(parsePage(screenPath(s,true)),{page:'peer',screen:s,linked:true})
    }else assert.equal(parsePage(path,true),null)
  }
  for(const path of ['/linked','/linked/usage','/setup','/pair','/assist/approve','/install/../','/goals?q=123','/usage#access','/install/constructor','/account/%23']) assert.equal(parsePage(path,true),null)
  for(const p of installerPlatforms) for(const guide of [false,true])
    assert.deepEqual(parsePage(installerPath(p,guide),true),{page:'install',platform:p,guide})
})
test('setup links contain only verified-format private numeric origins and canonical platform paths',()=>{
  for(const host of ['100.64.0.0','100.127.255.255','100.99.2.123']){
    const origin='http://'+host+':9443'
    assert.equal(privateInstaller(origin),origin+'/install')
    const options={origin,platform:'android',audience:'guest'}
    const prompt=onboardingPrompt(options)
    assert.ok(prompt.includes(origin+'/install/android'))
    assert.ok(prompt.includes('private share'))
    assert.ok(setupText(options).includes('Android'))
    assert.match(prompt,/SHA-256/)
  }
  for(const origin of ['http://127.0.0.1:9043','http://100.63.255.255:9443','http://100.128.0.1:9443','http://100.66.09.1:9443','http://100.66.300.1:9443','http://100.66.1.4:9443#join=secret','https://host.test','http://100.66.1.4:9443/path','http://100.66.1.4:9443@host.test']){
    assert.equal(privateInstaller(origin),'')
    assert.ok(!onboardingPrompt({origin}).includes(origin))
  }
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ownerScreens,sharedScreens,screenPath,parsePage,installerPath,installerPlatforms} from '../web/routes.js'
import {privateInstaller,onboardingPrompt,setupText,setupSteps,networkPrompt,installerURL} from '../web/tailscale-setup.js'
import {packages,releasePrompt} from '../web/release.js'

test('desktop note links are owner pages for a new draft or a UUID only',()=>{
  for(const id of ['new','12345678-a123-b456-C789-1234567890ab']){
    const path='/notes/'+id
    assert.deepEqual(parsePage(path),{page:'index',screen:'notes',linked:false})
    assert.equal(parsePage(path,true),null)
    assert.equal(parsePage('/linked'+path),null)
  }
  for(const id of ['','NEW','new/','%6Eew','new?edit','new#extra','a'.repeat(36),'new/delete','..'])
    assert.equal(parsePage('/notes/'+id),null)
})

test('each dashboard destination has one page and no route can run actions',()=>{
  for(const screen of ['browsers','desktops']){
    const path='/remotes/'+screen
    assert.equal(screenPath(screen),path)
    assert.deepEqual(parsePage(path),{page:'index',screen,linked:false})
    for(const bad of ['/linked'+path,path+'/new',path+'?target=mac']) assert.equal(parsePage(bad),null)
  }
  for(const alias of ['/browsers','/remotes']){
    assert.deepEqual(parsePage(alias),{page:'index',screen:'browsers',linked:false})
    assert.equal(parsePage(alias,true),null)
  }
  for(const path of ['/linked/browsers','/browsers/new','/browsers?url=example.org','/remotes/unknown']) assert.equal(parsePage(path),null)
  assert.equal(parsePage('/advanced')?.screen,'advanced')
  for(const path of ['/linked/advanced','/advanced/tmux','/advanced?machine=mac']) assert.equal(parsePage(path),null)
  for(const [path,screen] of [['/account','account'],['/settings/account','account'],['/accounts','pool'],['/settings/accounts','pool'],['/settings/machine-pool','pool'],['/history','activity'],['/settings/history','activity']]){
    assert.deepEqual(parsePage(path),{page:'index',screen,linked:false})
    assert.equal(parsePage(path,true),null)
  }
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
    const options={origin,platform:'windows',audience:'guest'}
    const prompt=onboardingPrompt(options)
    assert.ok(prompt.includes(origin+'/install/windows'))
    assert.ok(prompt.includes('private share'))
    assert.ok(setupText(options).includes('Windows'))
    assert.match(prompt,/SHA-256/)
  }
  for(const origin of ['http://127.0.0.1:9043','http://100.63.255.255:9443','http://100.128.0.1:9443','http://100.66.09.1:9443','http://100.66.300.1:9443','http://100.66.1.4:9443#join=secret','https://host.test','http://100.66.1.4:9443/path','http://100.66.1.4:9443@host.test']){
    assert.equal(privateInstaller(origin),'')
    assert.ok(!onboardingPrompt({origin}).includes(origin))
  }
})

test('phone guides use public install pages and are excluded from private package links',()=>{
  for(const name of ['ios','android']){
    const path='/install/'+name
    assert.equal(installerPath(name),path)
    assert.deepEqual(parsePage(path),{page:'install',platform:name,guide:false})
    assert.equal(parsePage(path,true),null)
    assert.equal(parsePage(path+'/tailscale'),null)
    assert.equal(installerURL('http://100.64.0.1:9443',name),'')
    assert.equal(packages[name],undefined)
  }
})

test('only supported desktop builds have private package routes and installer URLs',()=>{
  const origin='http://100.64.0.1:9443'
  assert.deepEqual(installerPlatforms,['macos','windows','linux-x64','linux-arm64'])
  assert.deepEqual(Object.keys(packages),installerPlatforms)
  for(const platform of ['unknown','linux','macos-arm64']){
    const path='/install/'+platform
    const options={platform,origin}
    assert.equal(installerPath(platform,true),'/install/tailscale')
    for(const suffix of ['','/tailscale']) for(const peer of [false,true])
      assert.equal(parsePage(path+suffix,peer),null)
    assert.equal(installerURL(origin,platform),'')
    assert.equal(packages[platform],undefined)
    assert.equal(releasePrompt(platform),'')
    assert.equal(setupText(options),'')
    assert.deepEqual(setupSteps(options),[])
    assert.equal(networkPrompt(options),'')
    assert.equal(onboardingPrompt(options),'')
  }
})

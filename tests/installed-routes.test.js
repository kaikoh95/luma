import test from 'node:test'
import assert from 'node:assert/strict'
import {link,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {installedRoutes} from '../hub/installed-routes.js'

// Every discovery call uses a disposable explicit home, including failures.
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'luma-routes-')),home=join(dir,'home')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(home)
  const path=name=>join(home,name)
  async function put(name,value=''){
    const file=path(name)
    await mkdir(dirname(file),{recursive:true})
    await writeFile(file,typeof value==='string' || Buffer.isBuffer(value)?value:JSON.stringify(value))
    return file
  }
  return {path,put,scan:(platform='darwin')=>installedRoutes({home,platform})}
}

test('personal skill folders only, with no frontmatter, instructions, nested paths or hidden names',async t=>{
  const {put,scan}=await fixture(t)
  for(const name of ['.agents/skills/briefing','.codex/skills/briefing','.codex/skills/research',
    '.claude/skills/briefing','.gemini/skills/recap','.claude/skills/synced','.codex/skills/.system',
    '.claude/skills/group/nested','workspace/.claude/skills/project'])
    await put(name+'/SKILL.md','---\nname: private-override\n---\n# internal details')
  await put('.agents/skills/no-marker/README.md')
  assert.deepEqual(await scan(),[
    {kind:'skill',name:'briefing',via:'Claude Code'},
    {kind:'skill',name:'briefing',via:'Codex'},
    {kind:'skill',name:'recap',via:'Gemini'},
    {kind:'skill',name:'research',via:'Codex'}
  ])
})

test('Codex table names and explicit plugins only, never multiline values, tool overrides or marketplaces',async t=>{
  const {put,scan}=await fixture(t)
  await put('.codex/config.toml',[
    '\uFEFF# [apps.comment]', 'instructions = """', '[apps.fake-from-prompt]', '"""',
    "other = '''", '[mcp_servers.fake-from-literal]', "'''",
    '[mcp_servers.cookbook] # header','command = "hidden#command"',
    'args = [', '  "[mcp_servers.fake]",', '  "secret",', ']',
    '[mcp_servers.cookbook.env]', 'enabled = false',
    '[mcp_servers."daily-news"]','url = "https://example.invalid/a?x=hidden"',
    '[mcp_servers.off]','enabled = false # inactive',
    "[ apps . 'mail' ]",'enabled = true','[apps.mail.tools.remove]','enabled = false',
    '[apps._default]', 'enabled=false', '[apps.hidden]', 'other=true',
    '[plugins."journal@private-store"]', 'enabled = true',
    '[plugins."journal@another-store"]', 'enabled = true',
    '[plugins."disabled@private-store"]', 'enabled = false',
    '[plugins."unconfirmed@private-store"]',
    '[plugins."other@private-store".mcp_servers.example]','enabled=true',
    '[plugins."missing-marketplace"]','enabled=true','[projects."private-path"]', 'enabled=true'
  ].join('\r\n'))
  assert.deepEqual(await scan(),[
    {kind:'mcp',name:'cookbook',via:'Codex'},
    {kind:'mcp',name:'daily-news',via:'Codex'},
    {kind:'connector',name:'journal',via:'Codex'},
    {kind:'connector',name:'mail',via:'Codex'}
  ])
  await put('.codex/config.toml','[apps.disabled]\nenabled=true\n[features]\napps=false')
  assert.deepEqual(await scan(),[])
})

test('names only from top-level user settings, excluding project, auth, plugin settings and disabled entries',async t=>{
  const {put,scan}=await fixture(t)
  const hidden={url:'https://example.invalid/secret',command:'DO NOT RUN',args:['private'],env:{KEY:'secret'}}
  await put('.claude.json',{
    mcpServers:{Calendar:hidden,off:{disabled:true},invalid:[],other:3,empty:null},
    projects:{private:{mcpServers:{private:hidden}}},account:{email:'private@example.invalid'}
  })
  await put('.claude/settings.json',{enabledPlugins:{'design@local-market':true,'builder@local-market':false},
    extraKnownMarketplaces:{private:{}},env:{mcpServers:{private:hidden}}})
  await put('.gemini/settings.json',{mcpServers:{'Daily News':hidden,off:{enabled:false}},other:{mcpServers:{private:hidden}}})
  await put('.gemini/oauth_creds.json',{mcpServers:{private:hidden}})
  await put('.claude/.credentials.json',{mcpServers:{private:hidden}})
  await put('.codex/auth.json',{mcpServers:{private:hidden}})
  assert.deepEqual(await scan(),[
    {kind:'mcp',name:'Calendar',via:'Claude Code'},
    {kind:'mcp',name:'Daily News',via:'Gemini'},
    {kind:'connector',name:'design',via:'Claude Code'}
  ])
})

test('respects Gemini user-level allow and exclusion lists without exposing their other entries',async t=>{
  const {put,scan}=await fixture(t)
  await put('.gemini/settings.json',{
    mcp:{allowed:['1planner','internal','absent'],excluded:['internal']},
    mcpServers:{'1planner':{},internal:{},other:{}}
  })
  assert.deepEqual(await scan(),[{kind:'mcp',name:'1planner',via:'Gemini'}])
})

test('selects the platform-specific Claude Desktop user configuration only',async t=>{
  const {put,scan}=await fixture(t)
  const folders={darwin:'Library/Application Support',win32:'AppData/Roaming',linux:'.config'}
  for(const [name,folder] of Object.entries(folders))
    await put(folder+'/Claude/claude_desktop_config.json',{mcpServers:{[name]:{}}})
  for(const platform of Object.keys(folders))
    assert.deepEqual(await scan(platform),[{kind:'mcp',name:platform,via:'Claude Desktop'}])
  assert.deepEqual(await scan('other'),[])
})

test('rejects malformed labels, private paths, addresses, opaque identifiers and token-shaped names',async t=>{
  const {put,scan}=await fixture(t)
  const invalid=['','    ',' hidden','trailing ','a'.repeat(65),'a\nb','z\u202etest','<b>name</b>',
    '../private','/home/private','C:\\private','a@b.org','example.org','localhost','127.0.0.1',
    'https://example.invalid','user:password','bad#fragment','127-0-0-1','__proto__','constructor',
    'API_KEY','Bearer abcdef','GhP_examplestring','sk-example','xoxb-mock','plugin_asdk_app_abc123',
    'app_781f164a78c142d19c82ab3c58aa31db','bafecafe-1223-1234-1234-1234567890ab']
  await put('.claude.json',{mcpServers:Object.fromEntries(invalid.map(name=>[name,{}]))})
  await put('.codex/config.toml','[apps.connector_aaaabbbbcccc1234]\n[mcp_servers."bad/path"]\n[plugins."bad@user.example"]\nenabled=true')
  await put('.gemini/skills/api-token/SKILL.md')
  assert.deepEqual(await scan(),[])
})

test('ignores symlinks and hardlinks at file and directory boundaries',async t=>{
  const {path,put,scan}=await fixture(t)
  const file=await put('../outside/settings.json',{mcpServers:{private:{}}})
  await put('../outside/config.toml','[mcp_servers.private]')
  await put('../outside/SKILL.md')
  await mkdir(path('.claude/skills/marker'),{recursive:true})
  await symlink(path('../outside'),path('.codex'),'dir')
  await symlink(path('../outside'),path('.claude/skills/folder'),'dir')
  await symlink(file,path('.claude/skills/marker/SKILL.md'))
  await symlink(file,path('.claude.json'))
  await mkdir(path('.gemini'))
  await link(file,path('.gemini/settings.json'))
  await symlink(path('.claude'),path('../alias'),'dir')
  assert.deepEqual(await scan(),[])
  assert.deepEqual(await installedRoutes({home:path('../alias')}),[])
})

test('skips invalid or oversized sources without suppressing unrelated results',async t=>{
  const {put,scan}=await fixture(t)
  await put('.claude.json','{"mcpServers":{"secret":{}}')
  await put('.gemini/settings.json',Buffer.from([0xff,0x00]))
  await put('.codex/config.toml','[mcp_servers.too-big]\n#'+'a'.repeat(512*1024))
  await put('.agents/skills/too-big/SKILL.md',Buffer.alloc(512*1024+1))
  await put('.claude/skills/working/SKILL.md')
  const only=[{kind:'skill',name:'working',via:'Claude Code'}]
  assert.deepEqual(await scan(),only)
  await put('.codex/config.toml','[apps.incomplete]\ntext = """\n[mcp_servers.private]')
  assert.deepEqual(await scan(),only)
  assert.deepEqual(await installedRoutes({home:'relative'}),[])
})

test('catalog has a bounded, stable order and observes removals on the next scan',async t=>{
  const {put,scan}=await fixture(t)
  await put('.claude.json',{mcpServers:Object.fromEntries(Array.from({length:1000},(_,i)=>['server-'+i,{}]))})
  const results=await scan()
  assert.equal(results.length,160)
  assert.deepEqual(await scan(),results)
  await put('.claude.json',{})
  assert.deepEqual(await scan(),[])
})

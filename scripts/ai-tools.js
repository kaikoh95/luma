// Writes hub/ai-tools.json from the protocol's public registry: node scripts/ai-tools.js <registry.json>
// The command of a package is the program that it installs, which the registry does not say: see COMMANDS.
import {readFileSync, writeFileSync} from 'node:fs'

// Luma has its own way to the first three, and kimi-code takes the place of kimi.
const OUT = new Set(['claude-acp', 'codex-acp', 'gemini', 'kimi'])
// By package name, or by id where the file in the archive is not the installed command.
const COMMANDS = Object.fromEntries(
  `@augmentcode/auggie auggie, @ibm/bob bob, cline cline, @tencent-ai/codebuddy-code codebuddy,
  deepagents-acp deepagents-acp, dimcode dimcode, dirac-cli dirac, droid droid, fast-agent-acp fast-agent-acp,
  @github/copilot copilot, glm-acp-agent glm-acp-agent, @xai-official/grok grok, @moonshot-ai/kimi-code kimi,
  @minimax-ai/code-acp code-acp, minion-code minion-code, @compass-ai/nova nova, pi-acp pi-acp,
  @qoder-ai/qodercli qodercli, @kilocode/cli kilo, @smbcloud/sigit sigit, @qwen-code/qwen-code qwen, gitlab-duo duo, poolside pool`
    .split(',')
    .map(pair => pair.trim().split(/\s+/))
)
// What a tool needs to speak the protocol at all.
const ENV = {vtcode: ['VT_ACP_ENABLED', 'VT_ACP_ZED_ENABLED'], 'muse-code': ['MUSE_EXPERIMENTAL_ACP']}

const tools = new Map()
for (const agent of JSON.parse(readFileSync(process.argv[2], 'utf8')).agents) {
  const {npx, uvx, binary} = agent.distribution
  const from = npx ?? uvx ?? binary?.['darwin-aarch64'] ?? Object.values(binary ?? {})[0]
  if (OUT.has(agent.id) || !from) continue
  const packed = from.package?.replace(/(?<=.)(@|==)[\d.]+$/, '')
  const command = COMMANDS[packed ?? agent.id] ?? (from.cmd ? from.cmd.split('/').at(-1) : null)
  if (!command || !/^[\w.-]+$/.test(command)) {
    console.error('No command known for ' + agent.id)
    continue
  }
  const args = from.args ?? []
  const env = Object.fromEntries((ENV[agent.id] ?? []).map(name => [name, from.env[name]]))
  // Two entries that start the same command the same way are one tool.
  const same = command + ' ' + args.join(' ')
  if (!tools.has(same))
    tools.set(same, {
      id: agent.id,
      name: agent.name,
      website: agent.website ?? agent.repository ?? null,
      command,
      args,
      ...(Object.keys(env).length && {env})
    })
}
writeFileSync(new URL('../hub/ai-tools.json', import.meta.url), JSON.stringify([...tools.values()], null, 2) + '\n')

// Made-up data folders in today's format for the import of provider choices (Contract 5.8). Everything is invented.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// The ID forms of Contract 5.8.
export const forms = Object.freeze(['apple', 'local:synthetic-local', 'lmstudio:synthetic-studio', 'llamacpp:synthetic-cpp',
  'saved:openai', 'saved:openai:'+'0123456789abcdef01234567', 'claude', 'worker:claude', 'codex', 'worker:codex',
  'gemini', 'worker:gemini', 'current'])
export const features = Object.freeze(['chat', 'notes', 'goals', 'schedules', 'desktop'])
export const variant = 'synthetic-variant'

const programs = {claude:'Claude Code', codex:'Codex CLI', gemini:'Gemini CLI'}
const workers = {'worker:codex':'Codex agent', 'worker:claude':'Claude Code agent', 'worker:gemini':'Gemini agent'}
export const isProgram = id => Object.hasOwn(programs, id) || Object.hasOwn(workers, id)

// What today writes as the name of an ID, for the fixtures alone. The tests read the names with today's functions.
export function nameOf (id) {
  if(programs[id] || workers[id]) return programs[id] ?? workers[id]
  if(id==='apple') return 'Apple Intelligence'
  if(id.startsWith('local:')) return 'Ollama · '+id.slice(6)
  if(id.startsWith('lmstudio:')) return 'LM Studio · '+id.slice(9)
  if(id.startsWith('llamacpp:')) return 'llama.cpp · '+id.slice(9)
  return 'OpenAI · '+(id.split(':').length>2 ? variant : 'synthetic-api')
}

// Each scope has its own mode, so that a mix-up of two features shows.
export const preferences = Object.freeze({
  claude:{model:'synthetic-claude', effort:'high', permissions:{default:'plan', chat:'auto', notes:'dontAsk', goals:'acceptEdits'}},
  codex:{model:'synthetic-codex', effort:'low', permissions:{default:'read-only', schedules:'workspace-write'}},
  gemini:{model:'', effort:'', permissions:{default:'plan', chat:'default'}}
})
export const prefsFor = id => preferences[id.replace('worker:', '')]

const chatRoute = id => ({id, provider:id.startsWith('saved:') ? id.split(':')[1] :
  isProgram(id) ? (id.endsWith('gemini') ? 'geminiCLI' : id.replace('worker:', '')) :
    id.startsWith('local:') ? 'ollama' : id.split(':')[0],
kind:id.startsWith('saved:') ? 'saved' : workers[id] ? 'worker' : programs[id] ? 'cli' : 'model',
local:id==='apple' || id.startsWith('local:'),
...(isProgram(id) || id==='apple' ? {} : {model:id.startsWith('saved:')
  ? (id.split(':').length>2 ? variant : 'synthetic-api') : id.slice(id.indexOf(':')+1)}), name:nameOf(id)})

const agentSettings = (id, more={}) => ({enabled:true, provider:id, name:id==='current' ? 'OpenAI · synthetic-api' : nameOf(id),
  tools:[], connectors:{}, startInAgent:true, modelLed:true, autoSteps:true,
  ...(workers[id] ? {workerConsent:true} : {}), ...more})

// The key of luma.json that governs a feature today holds the ID. Nothing else chooses a model.
export function dataFor (id, feature, more={}) {
  const data = {profile:{name:'Sample Owner', intelligence:true, aiProvider:'openai', aiModel:'synthetic-api'},
    accounts:[{id:'owner', role:'owner', name:'Sample Owner'}], devices:[], notes:[]}
  // A writer of another company is chosen beside a local model, so that nothing has said yes to it yet.
  if(feature==='notes' && id!=='current') data.profile={name:'Sample Owner', intelligence:true, ollama:'synthetic-local'}
  if(isProgram(id)) data.workerPreferences={[id]:structuredClone(prefsFor(id))}
  if(id!=='current'){
    if(feature==='chat') data.chatRoute=chatRoute(id)
    else if(feature==='notes') data.noteWriterPreference={provider:id, name:nameOf(id),
      external:!(id==='apple' || id.startsWith('local:'))}
    else data.agentSettings=agentSettings(id)
  }else if(feature!=='chat' && feature!=='notes') data.agentSettings=agentSettings(id)
  return {...data, ...more}
}

export { agentSettings, chatRoute }

// A folder with luma.json and, where asked, a sealed connection file that the importer never reads.
export async function makeProfile (dir, data, {secrets}={}) {
  await mkdir(dir, {recursive:true})
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))
  if(!secrets) return
  await mkdir(join(dir, 'secrets'), {mode:0o700})
  await writeFile(join(dir, 'secrets', 'ai-connections.json'), JSON.stringify(secrets), {mode:0o600})
}

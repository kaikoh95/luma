// @ts-check
// The ADAPTER of gemini-cli (Contract 5.19): its agent protocol (ACP, JSON-RPC over stdio). Where the help lists
// no flag for it, the program runs one way, as today. The runner puts the program's script before these arguments.
import {agentProtocol} from './program-acp.js'
import {chosen, named, parsed, progress, reportEvent, textLines, usageEvent} from './program-codex.js'

const flag = help =>
  /--acp(?![\w-])/.test(help) ? '--acp' : /--experimental-acp(?![\w-])/.test(help) ? '--experimental-acp' : null

const argsFor = (launch, first) => {
  const model = named(launch.model)
  const mode = chosen(launch)
  return [...first, ...(model ? ['--model', model] : []), ...(mode ? ['--approval-mode', mode] : [])]
}

// stream-json: the goal on the input, which the runner then ends.
function oneWay(launch) {
  let answer = ''
  let stopped = false
  return {
    args: argsFor(launch, ['--output-format', 'stream-json']),
    first: textLines(launch),
    line(text) {
      const got = parsed(text)
      const events = []
      let done = false
      if (got.type === 'message' && got.role === 'assistant' && typeof got.content === 'string')
        answer = got.delta ? answer + got.content : got.content
      else if (got.type === 'tool_use') {
        answer = ''
        events.push(progress(got.tool_name === 'run_shell_command' ? 'command' : 'tool'))
      } else if (got.type === 'result') {
        const s = got.stats
        events.push(usageEvent({input: s?.input_tokens, output: s?.output_tokens, cached: s?.cached}))
        const failed = got.status !== 'success'
        if (!(stopped && failed)) events.push(reportEvent(answer || got.error?.message, failed))
        done = true
      }
      return {events, write: [], done}
    },
    answer: () => [],
    stop() {
      stopped = true
      return []
    }
  }
}

export const gemini = {
  id: 'gemini-cli',
  asking: ['auto_edit', 'plan'],
  asks: help => flag(help) !== null,
  open({launch, help, home, folder, mcp = null}) {
    // The folder of the attached files is outside the folder that the program works in.
    const also = folder && /--include-directories(?![\w-])/.test(help) ? ['--include-directories', folder] : []
    const acp = flag(help)
    const talk = acp ? agentProtocol(launch, argsFor(launch, [acp]), home, mcp, {flagged: true}) : oneWay(launch)
    return {...talk, args: [...talk.args, ...also]}
  }
}

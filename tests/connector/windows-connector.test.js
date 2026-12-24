// Contract 5.28, the door and the press on Windows. No run: nothing here compiles or starts windows/Connector.cs or
// windows/PressPrompt.cs. The tests read the two files as text and find what guards the pipe and the prompt. The
// checks that run them are windows/tests/ConnectorChecks.cs, on Windows.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const connector = read('windows/Connector.cs')
const prompt = read('windows/PressPrompt.cs')
// The body of one function, from its name to the next blank line at its own depth.
const part = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)))

test('no run, the text of windows/Connector.cs and PressPrompt.cs: the rights of the pipe, first instance, no remote client, the present user, the check of the server path, and one prompt at a time', () => {
  const instance = part(connector, 'static SafePipeHandle? Instance(', 'public Task Run(')
  // The present user alone: the owner of the token owns the pipe, and one rule gives the user every right.
  assert.match(instance, /\$"O:\{me\.Owner\.Value\}D:P\(A;;GA;;;\{me\.User\.Value\}\)"/)
  assert.match(instance, /first \? FILE_FLAG_FIRST_PIPE_INSTANCE : 0/)
  assert.match(instance, /PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES/)
  assert.match(connector, /FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000,/)
  assert.match(connector, /PIPE_REJECT_REMOTE_CLIENTS = 0x8,/)
  // Both pipes are first instances, and a name that is taken gives no door.
  assert.match(connector, /Instance\(doorName, true\)/)
  assert.match(connector, /Instance\(hubName, true\)/)
  // Every later instance is made before the one before it can close.
  assert.equal(connector.split('Instance(name, false)').length, 2)

  const dial = part(connector, 'public static async Task<int> Dial(', 'public void Dispose()')
  assert.match(dial, /if \(!Door\.IsMatch\(name\)\) return 1/)
  assert.match(dial, /PipeOptions\.Asynchronous \| PipeOptions\.CurrentUserOnly/)
  assert.ok(dial.indexOf('if (!ServerIsLuma(pipe)) return 1') < dial.indexOf('await Pump('))
  assert.match(dial, /GetNamedPipeServerProcessId\(/)
  assert.match(dial, /user != me\.User\?\.Value\) return false/)
  assert.match(dial, /string\.Equals\(server\.Path, Environment\.ProcessPath, StringComparison\.OrdinalIgnoreCase\)/)

  // The secret and an agent go to the hub that the app started, and the peer line names the present user alone.
  assert.match(connector, /if \(ClientPid\(pipe\) != \(uint\)hubPid\) \{\s+pipe\.Dispose\(\)/)
  assert.match(connector, /if \(uid == null \|\| uid != me\.User\?\.Value\) return null/)

  const open = part(prompt, 'public async Task<Outcome> Open(', 'public async Task<Outcome> Approve(')
  assert.match(open, /if \(running\) return Outcome\.Busy;\s+running = true;\s+try \{/)
  assert.match(open, /finally \{\s+running = false;/)
  // Nothing is written to the hub before Windows has answered yes.
  assert.ok(open.indexOf('if (!proven || !hub.Ready) return Outcome.Cancelled') < open.indexOf('hub.Press('))
  assert.match(prompt, /AcceptButton = null/)
})

test('no run, the text of the two prompts: every word that the prompt shows is that of the Mac', () => {
  const mac = read('mac/Launcher/PressPrompt.swift')
  const words = (text, pattern) => [...text.matchAll(pattern)].map(found => found[1]).sort()
  assert.deepEqual(
    words(prompt, /Word\((?:card\.Yes \?\? )?"([^"]+)"/g),
    words(mac, /addButton\(withTitle: (?:card\.yes \?\? )?"([^"]+)"\)/g)
  )
  assert.deepEqual(words(prompt, /AccessibleName = "([^"]+)"/g), words(mac, /setAccessibilityLabel\("([^"]+)"\)/g))
  // The reason of the prompt of the system: the word, the title in quotes, and the label.
  assert.ok(mac.includes('(choice == .approve ? card.yes ?? "Approve" : "Decline") + " \\"\\(card.title)\\""'))
  assert.ok(
    prompt.includes('(choice == Choice.Approve ? card.Yes ?? "Approve" : "Decline") + " \\"" + card.Title + "\\""')
  )
  assert.ok(mac.includes('" for \\($0)"') && prompt.includes('" for " + card.Label'))
})

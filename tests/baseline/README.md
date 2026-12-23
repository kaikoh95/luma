# Baseline of today's Luma

Step 1 of the v1 sequence ([01-System](../../Luma-v1/01-System.md#sequence-with-exit-criteria)) measures Luma as it is
before anything is rebuilt. No product code changes for it, no target is set and no number here is called fast or slow.

The model is scripted and every fixture is made up. The figures show Luma's own calls, bytes, writes and time on one
Mac. They say nothing about a real model's speed, tokens or price.

## Commands

Set up once with `npm ci`, `npm ci --prefix site` and `npm --prefix site run build`.

| Command | What it does |
| --- | --- |
| `npm run baseline -- smoke` | A few samples of every measure, written to `tmp/baseline/smoke.json`. Never a record |
| `npm run baseline -- record` | One full pass, written to `tmp/baseline/<commit>-<pass>.json` |
| `npm run baseline -- check <file>` | Says, clause by clause of step 1, whether a record covers it |
| `npm run baseline -- compare <passes>` | Puts passes of one build side by side with their spread. `-- <passes>` adds a second build |
| `npm run test:baseline` | The three browser tests of the harness, one after another |

`record.js` holds the record format and `check`. `tests/baseline-results.test.js` holds every committed record to it. A results folder may also hold the records that a step's exit keeps: `crash.json`, `exit.json`, `flush.json`, `proof.json` and `step.json`. These must be JSON and hold nothing private, and they are not passes.

## Recorded passes

A pass is taken from a clean checkout, on mains power, with Low Power Mode off and nothing else at work on the machine.
The three passes are of one commit. They are copied into `results/step-1/` as `<commit>-1.json` to `<commit>-3.json`
after the last one, because a new file in the checkout would change the next pass.

Until step 1 is merged, a later change to `tests/baseline/*.js`, or to a product file in `hub/`, `web/` or `site/`, voids
all three passes. The step's branch is merged with merge commits only, without squash or rebase, so the named commit stays reachable.

The passes stand side by side. None is averaged, pooled or picked. Each record holds the load before and after its pass.

**Recorded so far: none.** A smoke run is not a record.

## How to read a series

- p50 and p95 are nearest-rank. No p95 is given below 40 ranked values, so a cold series has p50 and the slowest of ten.
- A timeout or a product failure ranks slower than every finished sample. A rank that falls there reads `over-limit`.
- Warm-up attempts are thrown away and counted in `discarded`. Attempts left out are counted in `harnessDrops` and
  `refused`.
- `missing` lists what was not measured and what would measure it. `check` prints every other cut.

## The set-up

**Coordinator.** The product's own `start()` with a made-up owner, key store, connections and notes, no network, no
installed agent and no live portal. The full list of what is replaced is at the top of [coordinator.js](coordinator.js).

**Model.** [scripted-provider.js](scripted-provider.js) answers each completion request with one fixed reply, at once
(`scripted-0`) or after one of a fixed list of times from 400 to 3,340 ms (`scripted-spread`). Every sample keeps its
model time. Compare `luma-added-ms`, not the total, between builds.

**Stores.** Small, or large: about 5 MB of made-up chats and notes. 5 MB is an assumption, because no owner data was
read.

**Pages.** Both run in the Chromium this repository pins, full build, headless. `desktop-web` is the desktop page in
that browser. **It is not the Mac app**: the app's web view and its credential helper were not measured. The portal page
comes from the real portal server (`site/server.js`) on the same machine, with a made-up Google-shaped sign-in. The
hosted portal, with its edge, Durable Object and database time, was not measured.

**Networks.** **The networks are emulated**, on the portal only, by a small link between the browser and the portal
server ([link.js](link.js)). The coordinator talks to the portal directly, and nothing else on the Mac is slowed.
Slowing starts after the page has loaded, so no figure holds page loading. The desktop page shares a machine with its
coordinator and has no profile. No real phone or mobile network was used.

| Profile | Round trip | Down / up | CPU | Page |
| --- | --- | --- | --- | --- |
| `none` | not slowed | not slowed | not slowed | 1220 × 870 |
| `constrained` | 400 ms | 400 / 400 kbit/s | not slowed | 1220 × 870 |
| `slow-mobile` | 150 ms | 1,600 / 750 kbit/s | slowed four times | 390 × 844, touch |

Each stage note in a record holds what was measured before and after that opening. The clock error it prints includes
the harness's own clock, which no series uses, so it overstates the error between the page and the coordinator. The CPU
factor is what the page measured, and `asked` is what the browser was given to reach it.

## What cold means

- **For a turn** (`turn.js`): a new Node process boots a new coordinator and sends one turn, with no warm-up. The turn's
  clock starts at the send, so process start and coordinator set-up are not in it. Nothing empties the operating
  system's caches.
- **For a page** (`first-output.js`): every sample opens a new coordinator, portal server and browser, signs in and
  links, then sends its first message. It is a first turn, not a page-load time.

A warm series runs in one process or on one open page, after three warm-up turns.

## First-turn cost, tool calls, retries and background work

`turn.js` runs each case on the coordinator alone, with no browser. The two reference greetings, `greeting-native` and
`greeting-in-text`, take 50 warm and 10 cold turns. Every other case takes five warm turns and changes one thing about
the greeting. The case names say what.

- `calls` counts model requests, or starts of the made-up agent program.
- `assembled-bytes` splits each request into its parts, added over the calls of the turn. The parts add up to what was
  sent. A part that cannot be seen is marked unknown. `transport-bytes` is the request bodies.
- **`estimated-input`** is a quarter of the assembled bytes. **`meter-fallback-input`** is what Luma's own meter writes
  into the run when the model reports no usage: a quarter of the bytes of the serialised prompt object, added over every
  call (`hub/metrics.js:165`, `:177`, `:328`). The two are different estimates, and **neither is a provider's count**.
  Real provider tokens, cache and reasoning tokens and price are missing: they need a paid call.
- `tool-steps`, `provider-processes` and `provider-tool-events` count what Luma can see. A real program's own number of
  tool calls is missing: it needs a paid call.
- `state-writes` counts saves of the whole state file. **It leaves out transcript rows**, which go to a file of their own
  (`hub/workspace-store.js:42-53`). `first-output.js` counts those apart as `transcript-writes`.
- `optional-reads`, `probes` and `key-opens` count Universe reads, checks of the machine and opens of the key store,
  which here is held in memory. Warm turns read no probes because they follow within the 30 seconds for which the
  product keeps its browser list (`hub/agent-browser.js:97-104`). After a longer pause the cold count comes back.
- The figures of a turn are sums over its calls. Neither figures for each call nor the number of tools offered are
  recorded.
- Retries (`greeting-rate-limited`, `greeting-invalid-decision`), background work (`greeting-learning`) and child runs
  (`delegated-chat`) have series of their own, with attempt `retry`, `background` or `child`.

## Time to first output

`first-output.js` sends `hi` in a new chat on each page. The clock starts at the send press's own event time in the page:
the Enter key, or on `slow-mobile` the press on the Send button, because the compact portal page does not send on Enter.
It stops at the first painted answer text, taken as the first task after the next animation frame.

- `first-output-ms` is that whole time. `progress-ms` runs to the first painted progress label, which never stands in
  for the answer.
- `luma-added-ms` is `first-output-ms` less the model time of the turn. **It leaves out the Mac credential helper**,
  which the baseline replaces with a key store in memory.
- Turns on the portal start at least five seconds apart, to stay under the product's limits.
- The portal page reads an answer in steps, so an answer can wait for the page's next read: one that is ready between
  about 0.32 and 1.63 s after the press, and also one that is ready less than about 1.3 s after a held read began
  (`web/run-stream.js:87`, `site/public/workspace.js:236`). The warm `scripted-spread` series hold these waits.
- `sign-in-reads` and `transcript-writes` are counted from the press until transcript writes have stopped, so they also
  hold the state reads of that last quiet moment.

## The 13k figure

An earlier greeting showed about 13,000 input tokens. Each record holds one finding, `greeting-13k`, over the
`meter-fallback-input` of the greeting cases. 12,500 is the smallest figure that rounds to 13 thousand.

- **`not-reproduced` is the expected result**, because no case that was not sized to reach 12,500 is expected to reach
  it.
- `named` means that a configuration the product allows, which was not sized for it, reached 12,500. The finding lists
  each such case with its input.
- `largest` is the greeting case with the largest input outside the sized cases, and `reached` each such case at 12,500
  or more.
- `sized` holds the two cases made to reach the figure: `greeting-universe-always`, with 40,000 characters of
  always-applied Universe content, and `greeting-tool-rounds`, with four tool calls (five model calls). They show that
  content of that size, or that many calls, does reach the meter. They never count towards the result.
- `paths` holds the cases in which a made-up agent usage report reached the run's input as the adapter reads it.

None of this says what produced the earlier figure. Whether a real model takes tool steps on a greeting is missing, and
so is the size of a real agent program's own context. Both need a paid call (`provider-tool-count` and
`agent-own-context` in `missing`).

**Recorded result: none yet.**

## Typing and saving

`notes.js` opens a note on each page and sends real key presses. All of it is warm: the note is already open, so no
figure holds opening, loading or parsing a note. The notes are made up ([note-fixtures.js](note-fixtures.js)): 1,000
characters, about 133,000 and about 266,000 characters in many paragraphs, one paragraph of 100,000 characters, and a
mixed note with lists, code, diagrams, other scripts and a recording.

**Typing.** One key goes every 100 ms, whether or not the page has handled the last one, at the start, middle or end of
the note, with Enter and Backspace cases in the middle. `key-to-paint-ms` runs from the key press's own event time to
the first task after the animation frame that follows the changed text. `key-handler-ms` runs from the key press until
the page's own handling of the key is done. It holds no layout, no paint and no wait for a frame. `mounted-rows` is the
number of editor lines in the page afterwards.

A key that met a save is in the series with overlap `save`, also when it met a state read too. A key that met only a
state read is in `poll`, the rest in `none`, and `any` holds them all. In `typing-in-save` the unslowed pages send one
key right after the save shortcut, at most 40 times, and the slowed portal types while the label reads Saving.

**Saving.** Each case saves 50 times after two warm-up saves. Autosave and the shortcut are both measured with the small
store on the unslowed pages. The large store and the two slowed profiles are measured with the shortcut only. Saves on
the portal start at least 1.5 s apart.

- `save-wait-ms` (autosave only) runs from the key to the Saving label, `save-round-trip-ms` from that label to the next
  one, and `save-total-ms` from the key or the shortcut to that next label.
- `state-write-ms` is the time the coordinator spent saving its state file. `state-writes` counts those saves and, as
  above, leaves out transcript rows. `sign-in-reads` counts the portal page's session reads.
- `save-payload-bytes` is the largest request body of the save. `state-bytes` is the size of the state file.
- **`save-up-bytes` and `save-down-bytes` are counted in two ways, and the two surfaces are not compared.** The desktop
  page counts the save's own requests, headers and bodies. The portal counts the bytes on the wire at the link, TLS
  included, and leaves out a sample whose window held any other request of the page. The series reports how many it left
  out in `harnessDrops`.

Compare round trips between builds by `save-auto`: after the save shortcut the browser can hold the page's reply handling
until the next frame, so that round trip can hold a wait that is no part of the request.

A save that is refused or runs over the limit ends its case. A save that the product fails is counted as refused too, not
ranked slowest. `check` then refuses the record for the cell that is missing.

**Saved is not flushed.** The saved label means the coordinator's rewrite of the state file returned, not that the disk
has it (`hub/core.js:110-119`).

# Find AI apps, command-line clients and models

On the coordinator, open **Settings → Agent settings → On this computer**. In a linked owner browser, open **Workspace settings → Configure Agent → On the coordinator**. Both views describe the computer hosting the pool. Check the last scan time, then choose **Scan this computer** or **Scan coordinator** after installing a client or starting a server.

Turn on **Allow Agent for the owner account**, choose an available provider, select **Auto** or a 2–20 step limit and grant the Luma tools the task needs. Review the permissions and choose **Save Agent settings**. This choice applies to [Agent tasks](agent.md) on the coordinator and clients linked to the owner account. Regular chat and writing goals keep their existing model. Manage credentials, endpoints and connector registration on the coordinator.

## Desktop apps

Luma looks for common installation markers for Codex, Claude, Gemini, ChatGPT, Ollama and LM Studio. It checks application bundles on macOS, common program directories and launcher aliases on Windows, and desktop entries on Linux. Custom installations may be missed. An entry can also remain after an app is removed.

**Installed** means Luma found an installation marker. Luma does not start the app, read its conversations or obtain its sign-in. For Ollama and LM Studio, start the local server separately. For an API connection, use **Settings → AI provider**.

## Model servers

Discovery requests only the public model lists at the following fixed addresses on the coordinator. Luma sends no key, cookie or prompt and follows no redirects. It waits up to one second for each list, in parallel. Registered MCP connectors and command-line checks run separately and can take longer.

| Service | Model list | What to check |
| --- | --- | --- |
| [Ollama](https://docs.ollama.com/api/tags) | `http://127.0.0.1:11434/api/tags` | Install a local chat model. Luma filters cloud tags, remote entries and small placeholder files. |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat/models) | `http://127.0.0.1:1234/v1/models` | Enable the local server. The list can include downloaded models that load when you first send a request. |
| [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) | `http://127.0.0.1:8080/v1/models` | Serve a chat model. A short `--alias` makes it easier to recognize. Luma replaces a full GGUF file path with a label derived from its hash. |

Luma lists up to 60 candidates per service. It filters obvious non-chat models and unusual names. If your model is missing, try a short alias. A listing cannot establish that the model follows Agent’s JSON instructions. A server that requires authentication or listens on a different address may be absent. Keep its protections enabled.

**Check routing** means a compatible server answered on the expected port. The address identifies the local connection only. Other software can answer there or forward prompts to a remote provider. Choose a service you trust with the task, recent messages and tool results. Luma marks these compatible services as external and shows unknown costs. Their operators may log data or charge fees.

Before each model call, Luma checks that the selected ID is still listed. If it disappears, the call fails. Luma never selects a replacement automatically. Ollama receives requests at `/api/chat`. The compatible services receive `/v1/chat/completions` on the selected port. For a path-based llama.cpp model, only that same server gets its own ID back. Luma keeps the opaque identifier in settings and usage.

## Command-line clients

Luma looks for Codex CLI, Claude Code and Gemini CLI in standard installation folders. It also checks common package-manager locations, including npm, nvm and Volta. **Detected only** means an installation marker was found. An eligible client can also appear as a separate **Native agent · External** option on a Mac.

Discovery may run a supported client’s help command with a temporary home directory to check for required options. It does not send a chat request, sign in, test your subscription or establish that a provider will accept a particular task. Sign in separately as the operating-system user who runs Luma. On Windows, command-line clients support discovery only. On Linux, a compatible native Claude Code installation can provide text generation.

## Native agents on Mac

Use a supported installation on the **Mac coordinator**. A browser on another device can then choose that planner through the owner’s linked workspace. Installing the CLI on the browser’s machine has no effect on discovery.

| Choice | Installation Luma checks | Planning capability |
| --- | --- | --- |
| Codex agent | The signed standalone Codex installation with the standard launcher in `~/.local/bin` and a versioned standalone release. | Plan or to-do updates in an ephemeral, read-only Codex session. |
| Claude Code agent | A compatible, signed native Claude Code executable in a protected installation directory. | A private to-do list using `TodoWrite`. |
| Gemini agent | A supported Homebrew `gemini-cli` package in a standard Apple Silicon or Intel Homebrew location, with a compatible Node runtime. | A private to-do list using `write_todos`. |

Luma checks installation locations and file permissions, verifies code signatures for Codex and Claude Code, and checks the required CLI options under the Mac’s execution policy. Replaced binaries must pass the checks again. If an option is absent, check the installation on the Mac and rescan. A desktop app or an npm launcher can be detected without qualifying for native planning.

Selecting a native agent requires **two permissions**. Confirm that the named client can use its native planning tools and that the provider can receive the request, recent context and tool results. These can include extracts from chat files, notes and machine receipts. The CLI uses its own sign-in and can contact its provider. Provider limits, retention and charges can apply even when the workspace uses an encrypted connection to Luma.

Each planning request runs in a fresh temporary directory with a restricted Mac policy. It permits the client’s own sign-in resources and scoped planning work. Ordinary user documents, child-process launches and Apple events are outside that grant. Luma accepts a structured decision and checks it against the currently allowed tools. **Luma handles chat-file changes and machine actions**, including any required approval and receipt. The portal cannot supply an executable, shell command, custom flags or a working directory.

A native planning call can take up to two minutes. If verification fails, the client becomes unavailable or the response cannot be validated, check the task and its receipts. Luma does not silently switch providers or relax the policy. Start with a small task using only **Calculate**, then review the result before granting additional tools.

## Using Claude Code for text only

Choose **Claude Code** under **Command-line tools** for text generation. **Claude Code agent** is the separate Mac planner described above.

1. Install the vendor’s [native Claude Code build](https://code.claude.com/docs/en/setup) and sign in separately as the operating-system user who runs the coordinator. On macOS, Luma checks the Anthropic code signature. Linux users should verify the vendor’s signed release manifest or use a trusted package manager.
2. Check **On this computer → Command-line tools** in Agent settings. A supported installation appears as **Claude Code**. An available result confirms compatibility only. Luma does not test billing or account access.
3. Choose Claude Code and confirm external processing only if you trust this installation and your organization's policy. Agent instructions, recent messages and tool results may be sent to Anthropic and count against the signed-in account’s plan. Luma uses the CLI's own sign-in and omits API keys and other credentials from the child environment.

**Managed policy still applies.** Anthropic’s [safe mode guide](https://code.claude.com/docs/en/debug-your-config) describes administrator-managed hooks and hooks in enforced plugins that can still run. Those hooks may process prompts or access local resources according to organizational policy. Leave this provider off if that is unacceptable. Luma does not inspect or change managed settings. Text-only mode limits the model’s tools. It provides no operating-system sandbox for the CLI itself.

Luma checks standard native locations including `~/.local/bin`, `/usr/bin`, `/usr/local/bin`, and common Homebrew folders. It requires protected installation directories. Script launchers, unexpected symlink destinations and versions missing required controls are ineligible. Older clients can be updated separately through the vendor. Luma does not install or update them.

### What happens when you send to Claude Code

Each request uses a fresh private working directory and a single noninteractive turn. Luma disables built-in tools, MCP access, skills, user plugins, automatic memory and session persistence. It passes instructions, optional JSON schema and the prompt through standard input. Luma validates the returned text separately before considering an action. Existing device and account rules still apply.

The adapter limits input to 128 KiB, standard output to 512 KiB and generation time to 45 seconds. Stop and timeout terminate the local process group. Work already received by a provider may count against its quota. The adapter discards diagnostics, removes temporary files and never retries with weaker restrictions.

## Usage and limits

**Usage** records requests and model calls by chat and account. Each native planning invocation counts as one Luma call. A CLI can make several internal requests during that invocation. Luma sees the usage it returns and cannot independently count its private planning steps, internal retries or activity outside Luma.

- Codex can report input, cached input and output for the completed turn.
- Claude Code can report input, cache reads, cache writes and output. Cache reads and writes count once within total input. Luma includes the native planner’s USD estimate when Claude Code returns a valid amount.
- Gemini can report totals across several models. Luma combines prompt counts and includes reported thought tokens with candidate output.

When a successful response lacks valid counts, Luma estimates from the visible request and reply. A failed or interrupted call can leave usage unknown even if the provider processed it. An unknown amount can still incur a charge. Luma cannot determine your remaining subscription allowance or final bill.

## Offline tests

Run `node --test --test-concurrency=1 tests/agent-cli.test.js tests/agent-discovery.test.js tests/agent-portal.test.js tests/agent-auto.test.js` with Node 24. The tests use simulated installation records, fixture processes and synthetic model responses to exercise discovery, owner permissions, consent, usage, cancellation and continuation without sending a live prompt.

## Sign in to the Gemini agent on a Mac

The Gemini CLI keeps a project registry. Luma uses a separate Gemini profile so agent work does not change the list of projects in your regular profile. Install Gemini CLI with Homebrew. In Terminal on the coordinator, run these commands as your usual macOS user.

```sh
mkdir -p -m 700 "$HOME/.luma-gemini" &&
  cd "$HOME/.luma-gemini" &&
  HOME="$PWD" gemini
```

Choose the Google sign-in option, finish in your browser and exit Gemini. Open **Agent settings → Scan this computer**. Choose **Gemini agent**, review the tools and confirm the provider. The separate profile can retain the CLI’s own registry and task records. Account policies, login expiry or unsupported CLI releases may prevent a call. For a hosted Gemini connection, the coordinator also supports **Settings → AI provider**. Do not paste credentials into chat.

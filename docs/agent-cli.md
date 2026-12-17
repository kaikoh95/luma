# Find AI apps, command-line clients and models

On the coordinator, open **Settings → Luma intelligence → On this computer**. In a linked owner browser, open **Settings → Luma intelligence → Models by feature → On the coordinator**. Both views describe the computer hosting the Constellation. Check the last scan time, then choose **Scan this computer** or **Scan coordinator** after installing a client or starting a server.

Choose a provider, review the available settings and save. Owner chats use that provider automatically. Manage credentials, endpoints and connector registration on the coordinator.

## Desktop apps

Luma looks for common installation markers for Codex, Claude, Gemini, ChatGPT, Ollama and LM Studio. It checks application bundles on macOS, common program directories and launcher aliases on Windows, and desktop entries on Linux. Custom installations may be missed. An entry can also remain after an app is removed.

**Installed** means Luma found an installation marker. Luma does not start the app, read its conversations or obtain its sign-in. For Ollama and LM Studio, start the local server separately. For an API connection, use **Settings → AI provider**.

## Model servers

Automatic server discovery requests public model lists at the local addresses below. Luma sends no key, cookie or prompt to these addresses and follows no redirects. It waits up to one second per list, in parallel.

Choosing **Scan** also refreshes saved API connections using their configured credentials on the coordinator. The picker includes the saved model and up to 24 alternatives per connection. A failed refresh keeps the last list. Only model labels and identifiers go to linked clients. Prices entered for the saved model apply to that model alone.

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

Choose **Codex agent**, **Claude Code agent** or **Gemini agent** on a supported Mac or in its linked owner workspace. Sign in to the CLI on that Mac first. Luma checks the installation, version requirements and available options. A desktop app alone may be insufficient.

| Agent | Supported installation |
| --- | --- |
| Codex | Signed standalone release with the standard launcher in `~/.local/bin`. |
| Claude Code | Signed native executable in a protected installation directory. |
| Gemini | Homebrew `gemini-cli` and a compatible Node runtime. See [Gemini setup](#sign-in-to-the-gemini-agent-on-a-mac). |

For **machine tasks** like working on a local project, the selected agent can run your request with its existing tools, connectors and permissions. It starts in your home folder. Include the project name or path if needed. A CLI may have different permissions when running without a terminal. If it reports missing access, review that CLI’s settings and macOS permissions on the machine.

To install Luma on an iPhone or Android phone connected to that Mac, use the [phone installation prompt](mobile.md#install-with-an-agent). You handle device trust, signing choices and pairing.

For **Luma actions** like saving a workflow, the model proposes an action and Luma checks and performs it. These planning calls use a temporary workspace and can take up to two minutes each. The planning timeout does not limit a native machine task.

For Codex planning on Mac, Luma uses the model and supported reasoning effort from the standard Codex profile when available. It can also follow **Read only** and **Workspace write** within its temporary workspace. Full access, approval bypass, personal instructions, hooks and connectors stay out of planning. If a value is missing or unsupported, the planner uses its built-in default for that field. A scan shows the available defaults in **Luma intelligence**.

Your explicit **Chat settings** take priority over saved provider choices. Leaving a field on **Default** follows the machine for that field. Luma never writes these changes to your CLI profile.

The provider can receive the request, conversation context and information the agent reads while working. Provider fees may apply. Luma shows progress and the final answer. Check the actual result before repeating interrupted work.

## Using Claude Code for text only

Choose **Claude Code** under **Command-line tools** for text generation. **Claude Code agent** can also perform machine tasks on Mac.

1. Install the vendor’s [native Claude Code build](https://code.claude.com/docs/en/setup) and sign in separately as the operating-system user who runs the coordinator. On macOS, Luma checks the Anthropic code signature. Linux users should verify the vendor’s signed release manifest or use a trusted package manager.
2. Check **On this computer → Command-line tools** in Luma intelligence. A supported installation appears as **Claude Code**. An available result confirms compatibility only. Luma does not test billing or account access.
3. Choose Claude Code and confirm external processing only if you trust this installation and your organization's policy. Agent instructions, recent messages and tool results may be sent to Anthropic and count against the signed-in account’s plan. Luma uses the CLI's own sign-in and omits API keys and other credentials from the child environment.

**Managed policy still applies.** Anthropic’s [safe mode guide](https://code.claude.com/docs/en/debug-your-config) describes administrator-managed hooks and hooks in enforced plugins that can still run. Those hooks may process prompts or access local resources according to organizational policy. Leave this provider off if that is unacceptable. Luma does not inspect or change managed settings. Text-only mode limits the model’s tools. It provides no operating-system sandbox for the CLI itself.

Luma checks standard native locations including `~/.local/bin`, `/usr/bin`, `/usr/local/bin`, and common Homebrew folders. It requires protected installation directories. Script launchers, unexpected symlink destinations and versions missing required controls are ineligible. Older clients can be updated separately through the vendor. Luma does not install or update them.

### What happens when you send to Claude Code

Each request uses a fresh private working directory and a single noninteractive turn. Luma disables built-in tools, MCP access, skills, user plugins, automatic memory and session persistence. It passes instructions, optional JSON schema and the prompt through standard input. Luma validates the returned text separately before considering an action. Existing device and account rules still apply.

The adapter limits input to 128 KiB, standard output to 512 KiB and generation time to 45 seconds. Stop and timeout terminate the local process group. Work already received by a provider may count against its quota. The adapter discards diagnostics, removes temporary files and never retries with weaker restrictions.

## Usage and limits

**Usage** records requests and model calls by chat and account. Each planning call or native task invocation counts as one Luma call. A CLI can make several internal requests during that invocation. Luma sees the usage it returns and cannot independently count its private planning steps, internal retries or activity outside Luma.

- Codex can report input, cached input and output for the completed turn.
- Claude Code can report input, cache reads, cache writes and output. Cache reads and writes count once within total input. Luma includes the CLI’s USD estimate when Claude Code returns a valid amount.
- Gemini can report totals across several models. Luma combines prompt counts and includes reported thought tokens with candidate output.

When a successful response lacks valid counts, Luma estimates from the visible request and reply. A failed or interrupted call can leave usage unknown even if the provider processed it. An unknown amount can still incur a charge. Luma cannot determine your remaining subscription allowance or final bill.

## Offline tests

Run `node --test --test-concurrency=1 tests/agent-cli.test.js tests/agent-discovery.test.js tests/agent-portal.test.js tests/agent-auto.test.js tests/native-tasks.test.js tests/goal-providers.test.js` with Node 24. The tests use simulated installation records, fixture processes and synthetic model responses to exercise discovery, owner permissions, consent, usage, cancellation and continuation without sending a live prompt.

## Sign in to the Gemini agent on a Mac

For machine tasks, sign in to Gemini CLI as your usual macOS user. Luma also uses a separate Gemini profile for planning. With the Homebrew installation, set it up in Terminal on the Mac.

```sh
mkdir -p -m 700 "$HOME/.luma-gemini" &&
  cd "$HOME/.luma-gemini" &&
  HOME="$PWD" gemini
```

Choose the Google sign-in option, finish in your browser and exit Gemini. Open **Luma intelligence → Scan this computer**. Choose **Gemini agent**, review the tools and confirm the provider. The separate profile can retain the CLI’s own registry and task records. Account policies, login expiry or unsupported CLI releases may prevent a call. For a hosted Gemini connection, the coordinator also supports **Settings → AI provider**. Do not paste credentials into chat.

## Codex command reviews

In an owner chat, Luma can show a [Codex command approval](https://developers.openai.com/codex/app-server/#command-execution-approvals) for a single device or developer tool check. Examples include `xcrun devicectl list devices --timeout 15` and `adb devices -l`. Review the machine, folder and exact command. A device check may send device names and identifiers to your provider.

Approving once lets Codex resume that command. Declining stops the task. Luma never saves a rule for future commands. Complete accessory, trust and sign-in prompts directly on the device. Then use **Continue** in chat to check the result.

Luma uses an ephemeral app-server thread with Codex CLI 0.178.0 or later for interactive reviews. Your Codex approval policy still applies. Older clients, scheduled runs and explicit **Automatic review** use the existing command-line runner. They cannot display live Codex command approvals. Luma declines unsupported commands and stops if a review asks for broader permissions, a file edit or a network policy change.

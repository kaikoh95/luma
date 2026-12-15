# Find AI apps, command-line clients and models

On the coordinator, open **Settings → Agent settings → On this computer**. Luma checks for compatible software the first time you open Agent settings. Choose **Scan this computer** after installing a client or starting a model server. Only the local coordinator dashboard can see the inventory and change the selection.

Choose an available model, turn on **Allow Agent for the owner account**, select the tools, review the permission and choose **Save Agent settings**. This choice applies to [Agent tasks](agent.md) on the coordinator and clients linked to the owner account. Regular chat and writing goals keep their existing model.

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

Luma looks for Codex CLI, Claude Code and Gemini CLI in standard installation folders. It also checks common package-manager locations, including npm, nvm and Volta, even when a graphical launcher has a different search path from your terminal. Discovery checks installation metadata and eligible Claude Code builds’ help output without sending a prompt or checking account credentials. It never runs Codex or Gemini.

| Client | Availability | Reason |
| --- | --- | --- |
| Claude Code | Text generation on macOS and Linux with a compatible native installation | The [CLI reference](https://code.claude.com/docs/en/cli-reference) documents an empty built-in tool list, strict MCP configuration, restricted settings and disabled slash commands. |
| Codex CLI | Detection only | The [command reference](https://developers.openai.com/codex/cli/reference/) and [configuration reference](https://developers.openai.com/codex/config-reference/) describe individual controls for shell tools, image access, web search and plugins. A read-only workspace still allows reads. Ignoring user configuration and session persistence does not guarantee an empty tool set. |
| Gemini CLI | Detection only | [Headless mode](https://geminicli.com/docs/cli/headless/) and the [configuration reference](https://geminicli.com/docs/reference/configuration/) describe approval policies and settings-based tool lists. The installed CLI lacks an invocation that reliably excludes all tools, extensions, hooks and file context. |

For command-line clients, Windows currently supports detection only. The adapter relies on POSIX process groups to stop helpers. No version of the adapter accepts a custom executable path, a command string or extra flags through the coordinator.

## Using Claude Code

1. Install the vendor’s [native Claude Code build](https://code.claude.com/docs/en/setup) and sign in separately as the operating-system user who runs the coordinator. On macOS, Luma checks the Anthropic code signature. Linux users should verify the vendor’s signed release manifest or use a trusted package manager.
2. Check **On this computer → Command-line tools** in Agent settings. A supported installation appears as **Claude Code**. An available result confirms compatibility only. Luma does not test billing or account access.
3. Choose Claude Code and confirm external processing only if you trust this installation and your organization's policy. Agent instructions, recent messages and tool results may be sent to Anthropic and count against the signed-in account’s plan. Luma uses the CLI's own sign-in and omits API keys and other credentials from the child environment.

**Managed policy still applies.** Anthropic’s [safe mode guide](https://code.claude.com/docs/en/debug-your-config) describes administrator-managed hooks and hooks in enforced plugins that can still run. Those hooks may process prompts or access local resources according to organizational policy. Leave this provider off if that is unacceptable. Luma does not inspect or change managed settings. Text-only mode limits the model’s tools. It provides no operating-system sandbox for the CLI itself.

Luma checks standard native locations including `~/.local/bin`, `/usr/bin`, `/usr/local/bin`, and common Homebrew folders. It requires protected installation directories. Script launchers, unexpected symlink destinations and versions missing required controls are ineligible. Older clients can be updated separately through the vendor. Luma does not install or update them.

### What happens when you send to Claude Code

Each request uses a fresh private working directory and a single noninteractive turn. Luma disables built-in tools, MCP access, skills, user plugins, automatic memory and session persistence. It passes instructions, optional JSON schema and the prompt through standard input. Luma validates the returned text separately before considering an action. Existing device and account rules still apply.

The adapter limits input to 128 KiB, standard output to 512 KiB and generation time to 45 seconds. Stop and timeout terminate the local process group. Work already received by a provider may count against its quota. The adapter discards diagnostics, removes temporary files and never retries with weaker restrictions.

Usage includes reported cache reads and writes in input once. When a valid usage report is unavailable, Luma can estimate tokens. Any displayed dollar estimate depends on the rates configured for the provider. It may differ from a subscription or invoice.

## Offline tests

Run `node --test tests/agent-cli.test.js tests/agent-discovery.test.js` with Node 24. The tests use simulated installation records, Node fixture processes and synthetic model lists. They exercise discovery, account permissions, prompt delivery, token accounting, malformed responses, cancellation and restoration without sending a live prompt or accessing an installed client.

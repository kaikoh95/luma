# Installed AI clients

Luma looks for Codex CLI, Claude Code and Gemini CLI in standard installation folders on the coordinator. Detection and sign-in are separate. Discovery checks installation metadata and Claude Code’s help output without sending a prompt or checking account credentials. It never runs Codex or Gemini.

| Client | Availability | Reason |
| --- | --- | --- |
| Claude Code | Text generation on macOS and Linux with a compatible native installation | The [CLI reference](https://code.claude.com/docs/en/cli-reference) documents an empty built-in tool list, strict MCP configuration, restricted settings and disabled slash commands. |
| Codex CLI | Detection only | The [command reference](https://developers.openai.com/codex/cli/reference/) and [configuration reference](https://developers.openai.com/codex/config-reference/) describe individual controls for shell tools, image access, web search and plugins. A read-only workspace still allows reads. Ignoring user configuration and session persistence does not guarantee an empty tool set. |
| Gemini CLI | Detection only | [Headless mode](https://geminicli.com/docs/cli/headless/) and the [configuration reference](https://geminicli.com/docs/reference/configuration/) describe approval policies and settings-based tool lists. The installed CLI lacks an invocation that reliably excludes all tools, extensions, hooks and file context. |

Windows currently supports detection only. The adapter relies on POSIX process groups to stop helpers. No version of the adapter accepts a custom executable path, a command string or extra flags through the coordinator.

## Using Claude Code

1. Install the vendor’s [native Claude Code build](https://code.claude.com/docs/en/setup) and sign in separately as the operating-system user who runs the coordinator. On macOS, Luma checks the Anthropic code signature. Linux users should verify the vendor’s signed release manifest or use a trusted package manager.
2. Check the installation in the coordinator's AI settings. A supported installation appears as **Claude Code**. An available result confirms compatibility only. Luma does not test billing or account access.
3. Choose Claude Code and confirm external processing only if you trust this installation and your organization's policy. Chat, planning and writing context may be sent to Anthropic and count against the signed-in account’s plan. Luma uses the CLI's own sign-in and omits API keys and other credentials from the child environment.

**Managed policy still applies.** Anthropic’s [safe mode guide](https://code.claude.com/docs/en/debug-your-config) describes administrator-managed hooks and hooks in enforced plugins that can still run. Those hooks may process prompts or access local resources according to organizational policy. Leave this provider off if that is unacceptable. Luma does not inspect or change managed settings. Text-only mode limits the model’s tools. It provides no operating-system sandbox for the CLI itself.

Luma checks standard native locations including `~/.local/bin`, `/usr/bin`, `/usr/local/bin`, and common Homebrew folders. It requires protected installation directories. Script launchers, unexpected symlink destinations and versions missing required controls are ineligible. Older clients can be updated separately through the vendor. Luma does not install or update them.

## What happens when you send

Each request uses a fresh private working directory and a single noninteractive turn. Luma disables built-in tools, MCP access, skills, user plugins, automatic memory and session persistence. It passes instructions, optional JSON schema and the prompt through standard input. Luma validates the returned text separately before considering an action. Existing device and account rules still apply.

The adapter limits input to 128 KiB, standard output to 512 KiB and generation time to 45 seconds. Stop and timeout terminate the local process group. Work already received by a provider may count against its quota. The adapter discards diagnostics, removes temporary files and never retries with weaker restrictions.

Usage includes reported cache reads and writes in input once. When a valid usage report is unavailable, Luma can estimate tokens. Any displayed dollar estimate depends on the rates configured for the provider. It may differ from a subscription or invoice.

## Offline tests

Run `node --test tests/agent-cli.test.js` with Node 24. The suite uses local Node fixture processes for discovery, prompt delivery, token accounting, malformed responses and cancellation. It requires no vendor account, CLI installation or network access.

# AI and background chats

Start in **Companion**. Choose a machine and ask `What model are you using?`. The coordinator runs the conversation and checks the action against the destination’s current capabilities. The chosen machine receives the relevant action. It does not need its own model.

## Models by feature

Each Mac, Windows or Linux coordinator checks its own compatible installations when Luma starts. Choose a pool in the owner portal, then open **Settings → Agent settings → Models by feature**. Scan again after installing software or starting a model server. Discovery checks availability. It does not submit a test prompt or prove a provider account can run a task.

- **Chat** can use a discovered model, a saved connection or a compatible CLI. Confirm the provider and any external charges separately. Reset returns Chat to that coordinator’s local AI provider settings, including any authorized external connection there.
- **Agent** has its own model, tools, connector choices and start mode. Saving a Chat model does not authorize Agent.
- **Notes** follows a compatible Agent provider when possible. Use **Writing tools → Make default for Notes** to choose another one for this coordinator. A missing preference requires review. Each preview needs confirmation.
- **Schedules** use the approved configuration for the workflow. Review scheduled work again after changing Agent permissions.

The action destination and model host are separate. A paired device can receive actions without running a model. To run inference on another computer, start its coordinator and choose that pool in the portal. Pairing a phone or another account’s device does not grant access to its provider account.

## Manual AI provider

Open **Settings → AI provider** on the computer hosting the pool. Only the local coordinator dashboard can change credentials, endpoints and rates. In the web workspace, the model name beside the composer opens a description of the current choice.

| Choice | Setup |
| --- | --- |
| On this computer | Built-in commands work without AI. On supported Macs you can select Apple Intelligence explicitly. For local Ollama, start your installed service on port 11434 and choose **Refresh list**. Select an installed local model. |
| OpenAI · GPT, Anthropic · Claude, Google · Gemini, xAI · Grok | Enter a provider API key in its password field. Select **Find models** or type an exact model ID. Use a text model that supports the requested operation. |
| Ollama · Custom server | Enter a server the coordinator can reach. A bare address uses the native API. A path ending in `/v1` uses compatible chat completions. Enter the exact model tag or discover it. |
| Built-in commands | Turn AI off. Explicit supported commands, resource checks and device pairing continue to work. |

**Save settings** applies the selection. Test a conversational prompt like `Give me three names for a hiking group`. Discovery only checks the model list. A server can list a model that cannot run chat, accept a structured response or serve your account. A failed request does not automatically switch to another paid service.

### Choose a separate provider for Agent

The pool owner can open **Settings → Agent settings** on the coordinator or **Workspace settings → Configure Agent** in a linked owner browser. **Current model** follows the regular AI choice. Selecting another assistant affects Agent tasks across the owner’s linked clients. The portal can select a saved connection or an available model and grant individual tools. Credentials, endpoint changes and local server registration stay on the coordinator.

**Scan coordinator** checks software on the computer hosting Luma. On supported Macs, a [native agent](agent-cli.md#native-agents-on-mac) can plan with Codex, Claude Code or Gemini using its own sign-in. It requires separate consent for native planning tools in a temporary workspace. Luma validates file and device actions against your grants. Discovery cannot verify provider account access.

**Auto** allows progress beyond 20 steps with no fixed time limit on the whole run. You can leave chat and come back to [live progress](agent.md#follow-a-long-running-task). The coordinator must stay awake and connected. Provider costs can accrue in the background. Luma stops on completion, lost permission or stalled progress. Clear **Auto** to choose 2–20 steps per turn. Steps and billable model requests can differ. See [Agent setup](agent.md#choose-a-step-limit) and [usage limits](agent-cli.md#usage-and-limits).

### Connect an Ollama endpoint

- `http://127.0.0.1:11434` connects to the computer hosting the coordinator. Use **On this computer** for a local-only catalog and zero external API fees.
- `http://192.168.1.50:11434/api` illustrates an existing private server. HTTP sends unencrypted prompts. Use it only on a network you trust.
- `https://models.example.org/team/ollama/api/chat` and `https://models.example.org/team/v1/chat/completions` illustrate two proxy layouts. Luma preserves the prefix. The server must answer directly without redirecting.
- Put any API key in the separate key field. Luma requires HTTPS for keys outside loopback. Changing the address requires a fresh key or forgetting the old connection. Avoid credentials in addresses, model names, chat or installation prompts.

### Privacy and costs

Choosing an external service requires confirmation. This includes a custom Ollama server. The owner account’s paired clients, web workspace, writing tasks and AI-assisted plans can use that service. The service can receive your instructions, recent messages, draft text, matching app names and the available command formats. This can include content you paste from a clipboard. Screen images and the clipboard library are never automatically attached to model requests. Choose **On this computer** for sensitive work. Other pool members use the local fallback.

Luma encrypts saved API keys on the coordinator. The Mac package keeps the wrapping key in Keychain. Portable installations store it in the private coordinator profile. Protect that profile and its backups. A person who can read the entire portable profile could recover the keys. **Forget provider** removes the saved connection. Revoke the key with its provider to invalidate it elsewhere.

**Usage** shows totals and recent chats. Reported token counts take precedence. A tilde marks an estimate. To estimate external costs, enter input and output prices in USD per million tokens under **Optional pricing**. Cached input and cache writes default to the input price. Prices apply to future calls. Unpriced calls are marked separately. Luma cannot determine your final provider invoice. Local inference has no API fee.

## Work across machines in one conversation

1. Pick **Run on** or name an authorized machine. Try `On my Mac, open Calendar then on my Android, set a 5 minute timer`. Substitute your devices. A name that matches multiple machines needs clarification.
2. Inspect the destination of each step. Start the plan or schedule it. An eligible routine waits for each receipt before proceeding. A failed or uncertain step pauses the goal for review.
3. While a task is active, steer it with new instructions. In the web workspace choose **Steer** and send your change. On the coordinator type your update in the active chat. The new instruction replaces unfinished work. Use **New chat** for an independent request.
4. **Stop** cancels generation and withdraws pending work. An action already running on a machine can still finish. A previous action is not undone. Check **Activity** before repeating it. Pause a recurring schedule separately to prevent future runs.

The coordinator keeps the conversation alive when a tab closes. Keep it awake with Luma running. The receiving device must be reachable and able to run the action. Phones may require Luma in the foreground. Reopen the same chat to retrieve a result. The coordinator never automatically retries an uncertain action after a restart.

For an incomplete Agent task with a saved checkpoint, choose [**Continue**](agent.md#continue-an-incomplete-task) on the latest result. Review the follow-up and send it in the same chat on the original machine. Luma checks prior evidence and current permissions before doing further work. Check **Activity** first if a machine’s result is uncertain.

A chat session has access to supported Luma actions within its pairing. Agent’s file tools operate inside that chat’s private workspace. Chat does not grant general filesystem or shell access, override saved destinations or bypass screen consent. Other accounts need explicit grants on the receiving machine. The owner can withdraw access at any time. See the [control guide](control.md) for supervised screen sessions.

The coordinator keeps up to 80 recent turns per sender, plus active work, in its local profile. It stores requests, replies and references to the associated receipts and goals. The web workspace also has its own encrypted conversation history. Deleting a web chat requires stopping active work and reaching the coordinator. Action receipts, goals, schedules and usage have separate lifetimes.

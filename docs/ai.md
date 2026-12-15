# AI and background chats

Start in **Companion**. Choose a machine and ask `What model are you using?`. The coordinator runs the conversation and checks the action against the destination’s current capabilities. The chosen machine receives the relevant action. It does not need its own model.

## Pick a model

Open **Settings → AI provider** on the computer hosting the pool. Only the local coordinator dashboard can change credentials, endpoints and rates. In the web workspace, the model name beside the composer opens a description of the current choice.

| Choice | Setup |
| --- | --- |
| On this computer | Use Apple Intelligence when available. For local Ollama, start your installed service on port 11434 and choose **Check Ollama**. Select an installed local model. |
| OpenAI · GPT, Anthropic · Claude, Google · Gemini, xAI · Grok | Enter a provider API key in its password field. Select **Find models** or type an exact model ID. Use a text model that supports the requested operation. |
| Ollama · Custom server | Enter a server the coordinator can reach. A bare address uses the native API. A path ending in `/v1` uses compatible chat completions. Enter the exact model tag or discover it. |
| Built-in commands | Turn AI off. Explicit supported commands, resource checks and device pairing continue to work. |

**Save settings** applies the selection. Test a conversational prompt like `Give me three names for a hiking group`. Discovery only checks the model list. A server can list a model that cannot run chat, accept a structured response or serve your account. A failed request does not automatically switch to another paid service.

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

A chat session has access to supported Luma actions within its pairing. It does not create a shell, grant file access, override saved destinations or bypass screen consent. Other accounts need explicit grants on the receiving machine. The owner can withdraw access at any time. See the [control guide](control.md) for supervised screen sessions.

The coordinator keeps up to 80 recent turns per sender, plus active work, in its local profile. It stores requests, replies and references to the associated receipts and goals. The web workspace also has its own encrypted conversation history. Deleting a web chat requires stopping active work and reaching the coordinator. Action receipts, goals, schedules and usage have separate lifetimes.

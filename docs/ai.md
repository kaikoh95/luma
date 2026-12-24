# AI and background chats

Start a **New chat** in the app or owner portal. Luma can save notes, create workflows and delegate tasks to your machines. A supported [native agent](agent-cli.md#native-agents-on-mac) can work on local projects using its existing tools and permissions.

Luma uses your own AI account, API connection or local model. You don’t need a Luma subscription, and Luma doesn’t charge for AI usage. Your provider’s rates and limits apply to both conversations and delegated tasks.

**Run on** selects the destination. By default, Luma uses the AI provider set up on your coordinator. To use a provider installed on a paired machine, enable hosting there, then choose its provider in **Chat settings**. Model, effort and permission options depend on the installation. Overrides apply to that chat and machine in the current window. Reloading restores the defaults.

Select the header mascot on any page. **Chats** shows the current conversation, work in progress and recent chats. Choose a conversation to read the full thread, reply or review requests directly in the popup. **Expand chat** opens the conversation on the main page. The popup keeps its draft separate from the page draft. **Chats → New chat** starts a separate conversation. Use **More actions** for chat settings, files, diagrams and references, or **Start voice** to speak.

Hold **⌘** on Mac or **Ctrl** on Windows and Linux for shortcut hints. With **⌘** or **Ctrl**, **1** opens Chats, **2** Remotes, **3** Notes, **4** Goals, **5** Schedules, **6** Workflows, **7** Clipboard, **8** Universes and **9** Constellation. Usage and Advanced have no key: open them with their button. The Windows app has no page for 2, 6 or 8. Press **⌘B** or **Ctrl+B** to toggle the sidebar. Notes keeps Bold in the editor. Press **⌘⇧H** or **Ctrl+Shift+H** to return to Workspace Home. **Alt+Shift+H** also works. Press **Esc** in the main chat to stop the current task. Escape dismisses an open menu, dialog or chat popup first. In the portal, use **Alt+Shift** with a number if your browser reserves numbered shortcuts for tabs.

Use **@** for references or draw a diagram. With a coordinator provider, attach UTF-8 text, Markdown, CSV or JSON files up to 16 KiB each and 32 KiB combined. Files stay in the draft until you send. The selected provider can then read them. Reopen them with the paperclip → **Chat files** in that conversation.

## When a machine needs you

Open **Chats → Needs you** in the app or its linked owner portal. Both show supported questions and approvals. For actions tied to a private tab or local device, use the original workspace. You can leave the page and return while Luma runs on the host. To use a paired Mac, update both computers.

- **Approve once** lets the selected agent proceed with the displayed action. Check the machine and scope. A [supported Codex command](agent-cli.md#codex-command-reviews) waits for your decision inside the running process.
- **I’ve done this · Continue** asks the agent to check the device again. Handle system prompts directly on the device. This button grants no new access.
- **Open desktop** or **Request desktop access** opens the Mac’s screen from chat when the pairing allows it. Review any USB accessory prompt there. Handle any trust prompt on the phone itself. Choose **Continue setup** to let Luma verify the connection and resume.
- **Send answer** gives the selected agent a missing detail. Keep credentials and codes out of chat.

When several notifications arrive, select the count or the stacked edges to see every banner. Dismiss one with **×** or choose **Clear all**. This hides notices for the current workspace session and leaves tasks, timers and requests alone. A new request, a warning that clears and recurs, or a timer reaching zero will appear again.

A native agent can also pause by returning a request at the end of its run. Your response starts a follow-up with that agent in the same chat. The agent receives the original task and recent decisions and must check the result before continuing. Provider rates and limits apply. A refusal or lost connection can still end the task. Check what ran before retrying.

## Models by feature

Each Mac, Windows or Linux coordinator checks its own compatible installations when Luma starts. Choose a Constellation in the owner portal, then open **Settings → Luma intelligence → Models by feature**. Scan again after installing software or starting a model server. Discovery checks availability. It does not submit a test prompt or prove a provider account can run a task.

- **Chat** uses the primary agent automatically. The fallback model handles messages when no primary agent is configured.
- **[Desktop app tasks](control.md#run-an-app-task)** use the coordinator’s selected provider. Luma Intelligence can send screenshots through supported local models, signed-in command-line tools or provider APIs. Check the provider named in **Hand to Luma**. Both the connection and model need image support. Screenshot sharing starts off for every task.
- **Goals** use the selected machine’s default provider. In **New goal**, choose **AI provider** to use a different available provider for that goal only.
- **Schedules** use the agent on the coordinator. Changes to access can pause scheduled work for review.
- **Notes** follows a compatible Agent provider when possible. Use **Writing tools → Make default for Notes** to choose another one for this coordinator. A missing preference requires review. Each preview needs confirmation.

A paired machine can receive Luma actions without running a model. To run a goal on another computer, choose an online machine on your account with an available provider. The web portal uses the machines’ configurations.

## Manual AI provider

Open **Settings → AI provider** on the computer hosting the Constellation. Only the local coordinator dashboard can change credentials, endpoints and rates.

| Choice | Setup |
| --- | --- |
| On this computer | On supported Macs you can select Apple Intelligence explicitly. For local Ollama, start your installed service on port 11434 and choose **Refresh list**. Select an installed local model. |
| OpenAI · GPT, Anthropic · Claude, Google · Gemini, xAI · Grok | Enter a provider API key in its password field. Select **Find models** or type an exact model ID. Use a text model that supports the requested operation. |
| Ollama · Custom server | Enter a server the coordinator can reach. A bare address uses the native API. A path ending in `/v1` uses compatible chat completions. Enter the exact model tag or discover it. |
| No model selected | Choose a model to chat. Pairing, machine status and viewing sessions in Advanced work without AI. |

**Save settings** applies the selection. Test a conversational prompt like `Give me three names for a hiking group`. Discovery only checks the model list. A server can list a model that cannot run chat, accept a structured response or serve your account. A failed request does not automatically switch to another paid service.

### Choose a separate provider for Agent

The Constellation owner can open **Settings → Luma intelligence** on the coordinator or **Settings → Luma intelligence → Models by feature** in a linked owner browser. **Current model** follows the regular AI choice. Selecting another assistant affects Agent tasks across the owner’s linked clients. The portal can select a saved connection or available model and manage approved MCP tools. Credentials, endpoint changes and local server registration stay on the coordinator.

In **Luma intelligence**, choose **AI provider** first. Pick a model, reasoning effort and permissions where available. **Other model…** accepts a model ID when supported. A manual scan also asks saved API connections for available models. Opening settings checks local installations only. Save to change defaults.

Native tasks inherit the installed tool’s settings unless you choose a supported permission mode. Feature defaults and chat overrides take precedence over the global choice. Luma only lists permission modes it can apply. The machine’s operating system and managed policies still apply.

Agent chooses how many steps to take. You can leave chat and return to [live progress](agent.md#follow-a-long-running-task). Keep the coordinator awake and connected. Provider costs can accrue in the background. Luma stops on completion, lost permission or stalled progress. A step can involve multiple model requests. See [how a run finishes](agent.md#how-a-run-finishes) and [usage limits](agent-cli.md#usage-and-limits).

### Connect an Ollama endpoint

- `http://127.0.0.1:11434` connects to the computer hosting the coordinator. Use **On this computer** for a local-only catalog and zero external API fees.
- `http://192.168.1.50:11434/api` illustrates an existing private server. HTTP sends unencrypted prompts. Use it only on a network you trust.
- `https://models.example.org/team/ollama/api/chat` and `https://models.example.org/team/v1/chat/completions` illustrate two proxy layouts. Luma preserves the prefix. The server must answer directly without redirecting.
- Put any API key in the separate key field. Luma requires HTTPS for keys outside loopback. Changing the address requires a fresh key or forgetting the old connection. Avoid credentials in addresses, model names, chat or installation prompts.

### Privacy and costs

Choosing an external service requires confirmation. This includes a custom Ollama server. The owner account’s paired clients, web workspace, writing tasks and AI-assisted plans can use that service. The service can receive your instructions, recent messages, draft text, matching app names and the available command formats. This can include content you paste from a clipboard. Screen images and the clipboard library are never automatically attached to model requests. Choose **On this computer** for sensitive work. Other members use the local fallback.

Luma encrypts saved API keys on the coordinator. The Mac package keeps the wrapping key in Keychain. Portable installations store it in the private coordinator profile. Protect that profile and its backups. A person who can read the entire portable profile could recover the keys. **Forget provider** removes the saved connection. Revoke the key with its provider to invalidate it elsewhere.

On Windows, Linux and an unsigned Mac build, a paired machine keeps the credential for its link in a file that other programs running as you can read.

**Usage** separates Luma, machine agents and delegated tasks. Search recent sessions by chat title, machine or model. Expand a session to see which provider ran the work and which machine received it. **Open parent chat** returns to the original conversation when it’s available here. A chat lists delegated usage separately. Each call counts once toward your total.

Luma keeps details for up to 250 recent sessions. Older activity can appear as **Earlier usage**. A disconnected machine may be unable to report its final calls. Reported token counts take precedence. A tilde marks an estimate. To estimate external costs, enter input and output prices in USD per million tokens under **Optional pricing**. Cached input and cache writes default to the input price. Prices apply to future calls. Unpriced calls are marked separately. Luma cannot determine your final provider invoice. Local inference has no API fee.

## Work across machines in one conversation

1. Pick **Run on** or name an authorized machine. Try `On my Mac, open Calendar then on my laptop, set a 5 minute timer`. Substitute your devices. A name that matches multiple machines needs clarification.
2. Check each destination and review requests in chat. Use **Schedules** to run a task later.
3. In the main chat or popup, use **More actions → Steer** to replace unfinished work. Type a message and choose **Queue** to send it after the current turn finishes. Keep the app or tab where you queued it open. You can switch pages. Use **New chat** for an independent request.
4. **Stop** cancels generation and withdraws pending work. An action already running on a machine can still finish. A previous action is not undone. Check **History** before repeating it. Pause a recurring schedule separately to prevent future runs.

The coordinator keeps the conversation alive when a tab closes. Keep it awake with Luma running. The receiving device must be reachable and able to run the action. On a phone, open the web workspace and choose a paired desktop as the destination. Reopen the same chat to retrieve a result. The coordinator never automatically retries an uncertain action after a restart.

For an incomplete Agent task with a saved checkpoint, choose [**Continue**](agent.md#continue-an-incomplete-task) on the latest result. Review the follow-up and send it in the same chat on the original machine. Luma checks prior evidence and current permissions before doing further work. Check **History** first if a machine’s result is uncertain.

Luma’s **Chat files** live in a private workspace. A [native agent](agent-cli.md#native-agents-on-mac) may also use files and tools outside that workspace. Other accounts need explicit grants on the receiving machine. See the [control guide](control.md) for screen sharing.

The coordinator keeps up to 80 recent turns per sender, plus active work, in its local profile. It stores requests, replies and references to the associated receipts and goals. The web workspace also has its own encrypted conversation history. Deleting a web chat requires stopping active work and reaching the coordinator. Action receipts, goals, schedules and usage have separate lifetimes.

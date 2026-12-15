# Work with Agent

Agent lets the coordinator work through a task in chat. A model picks a tool, Luma checks the request and the model can use the result to decide what to do next. You can close the requesting client while the coordinator works. Leave the coordinator running, awake and connected.

## Try a small task

1. Open **Companion** on the coordinator. Choose **Agent** beside the composer. If setup opens, follow the steps below. Check the model name before you send.
2. With **Calculate** and **Save text** enabled, try `Use the calculator to find 18% of 120. Save the calculation and result in tip.md.`
3. Look for a calculation of 21.6 and a verified save. Open **tip.md** to check the contents. **Download** saves a separate copy on your device.

In the linked web workspace, choose **Agent** in a chat. On a paired app you can start a message with `Agent: `, as in `Agent: Use the calculator to find 18% of 120`. Check the selected mode for follow-up messages. In a client that uses the prefix, include it again to steer with another Agent task.

New chats start in regular mode. During a [supervised screen session](control.md), the web workspace handles screen instructions separately. End screen sharing before trying the example above. Agent tools do not grant screen access.

## Choose the model and tools

Only the local coordinator dashboard can change Agent settings. The choice applies to **all clients paired to the owner account**, including linked browsers. A member account cannot use Agent even if the owner shares a device.

With no saved Agent settings, an enabled local model makes Agent available with eight model decisions, the workspace and analysis tools, machine inspection and device actions. An external model requires a separate Agent selection and confirmation.

1. Open **Settings → Agent settings** or **Explore Agent tools**. Opening this panel runs discovery. Expand **On this computer** to see desktop apps, command-line tools and available models. Choose **Scan this computer** after changing an installation or starting a server. Luma checks standard installation folders, three local model services and previously registered MCP servers. A scan does not submit a chat prompt or verify a provider subscription.
2. Select **Allow Agent for the owner account**. Choose a model or assistant and set a limit of 2–20 model decisions. The last decision is reserved for the answer. A limit of four allows up to three tool calls. A model can also finish sooner or spend a decision correcting a request.
3. Select 1–32 tools. Start with just the tools the task needs. Review the data the model can receive, confirm permission and choose **Save Agent settings**.

To turn it off, clear the owner-account switch and choose **Disable Agent**. Saving settings or registering or removing a server stops running Agent tasks. If a selected model changes or becomes unavailable, review the selection again.

| Model choice | What to expect |
| --- | --- |
| Current model | Uses the coordinator’s active [AI provider](ai.md), including Apple Intelligence where available. |
| Local Ollama | Choose an installed model exposed by the local service. A listed model may still struggle with tool selection. |
| LM Studio and llama.cpp | Start a compatible server on this computer. Luma checks the model lists on ports 1234 and 8080. Choose an available text model. Check the service settings first. Luma treats these providers as external because a local endpoint can forward data. Costs may be unknown. |
| Desktop apps | Discovery can find standard installations of Claude, Codex, Gemini, ChatGPT, Ollama and LM Studio. A desktop app alone cannot grant access to its chat account. |
| Saved external connection | Choose a connection configured in **Settings → AI provider**, including a custom Ollama endpoint. Agent can use a different model from regular chat. |
| Claude Code | Supported native installations on macOS and Linux use the CLI’s own sign-in for text generation. Luma disables model tools and user customizations. Administrator-managed hooks can still run. |
| Codex CLI and Gemini CLI | Discovery only. Luma cannot reliably disable all tools and extensions for these clients. Windows detects installed CLIs but does not run them. See [installed AI clients](agent-cli.md). |

## What the tools can do

| Group | Access when selected |
| --- | --- |
| Workspace | List, save, edit, search, read and verify text files belonging to this sender and chat. Agent has no general file browser or terminal. |
| Analysis | Calculate arithmetic expressions or filter, sort and summarize a CSV or flat JSON table. **Query a table** can also create a new CSV or JSON result. |
| Machines | Inspect permitted devices and their reported resources or request a supported action on an online device. |
| Connectors | Search supported application names on an online machine you own, search the coordinator’s Luma notes, list this sender’s schedules, or discover Shortcut names on a Mac coordinator. Each permission is separate. Trusted local servers can add tools here. |

### Add a local connector

Use **Local MCP servers** in Agent settings to register a Model Context Protocol server you already run and trust. Enter a name and a Streamable HTTP address such as `http://127.0.0.1:8200/mcp`. Luma accepts only loopback hosts with explicit ports from 1024 to 65535. It does not start the server, import another app’s credentials or follow redirects.

Confirm trust and choose **Register server**. Review the discovered tools under **Connectors**, select the ones you want and save Agent settings. Registration alone grants no tool permission. Luma accepts only tools marked read-only with supported flat input fields. **The server itself must honor that declaration.** It receives the arguments sent to it and can use its own connections and access rights.

You can register up to six servers. A changed tool description, schema or annotation requires a fresh scan and approval. Removing a server revokes its tools. If no selected tools remain, Agent turns off. Review the remaining selections before saving again.

## Review progress and device actions

Open **Dashboard → Work in progress** on the coordinator or **Activity → Work in progress** in the web workspace to see active conversations. Pick a row to return to the chat or review its next step. If a device is near its reserve, an eligible single device command can offer a second destination. Confirm the machine or discard the request. A named target or saved destination stays fixed. A workflow that is already running stays on its assigned machines.

Watch the step list and check **Activity** for the destination and receipt. Android and Windows show the latest three steps. Each approved tool can run during the task without another prompt, subject to device review rules.

- An eligible action that matches your explicit request and chosen destination can run immediately on a machine in your account. This includes the coordinator itself in Agent mode.
- A newly proposed action needs review. Check the exact machine and arguments. Use the review control in chat when offered or review the request on its destination. Shared devices require a grant and review. Apple Shortcuts always require review.
- Luma waits up to four minutes for a device receipt. A missing, declined or failed receipt interrupts progress. A successful receipt describes what the device confirmed. For example, opening a web link confirms a handoff to a browser.

**Stop** withdraws pending work. **Steer** replaces the unfinished task with new instructions. Neither undoes completed changes. An action already running can still finish. After an interruption or coordinator restart, check Activity and the workspace before repeating a request.

## Files, privacy and usage

Agent saves UTF-8 text in the coordinator’s private profile under `agent-workspaces`. Each chat can hold 16 flat `.txt`, `.md`, `.csv` or `.json` files, up to 64 KiB each and 256 KiB total. The coordinator reads each saved file back and checks its SHA-256 digest. This verifies storage integrity. Review the content for accuracy before using it.

On the coordinator dashboard or in the linked web workspace, select a file to preview, copy or download it. Return through the same pairing and chat. Another installation on the owner account has its own workspace. Browsers using the same linked pool share that web pairing.

The model can receive recent conversation context, machine identifiers, file names, tool descriptions and excerpts of tool results. These can include note text, file content and device receipts. Keep secrets out of prompts and connected sources. Best-effort redaction when saving files cannot prevent earlier processing by a model. Each model call counts toward chat and account **Usage**. External fees and retention depend on the provider. Missing prices appear as unknown.

Download important files before deleting a chat. In the portal, stop active work and use **Settings → Delete current chat** while the coordinator is reachable. The coordinator dashboard’s **Clear history** removes its inactive chats and finished receipts. Saved workspaces can also be removed as older chats drop out of coordinator history or a sender is unpaired. Downloads, changes on devices, provider records and usage totals have separate lifetimes.

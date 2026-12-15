# Work with Agent

Agent lets the coordinator work through a task in chat. A model picks a tool, Luma checks the request and the model can use the result to decide what to do next. You can close the requesting client while the coordinator works. Leave the coordinator running, awake and connected.

## Try a small task

1. Open **Companion** on the coordinator. Choose **Agent** beside the composer. If setup opens, follow the steps below. Check the model name before you send.
2. Try `Use the calculator to find 18% of 120. Save the calculation and result in tip.md.`
3. Look for a calculation of 21.6 and a verified save. Open **tip.md** to check the contents. **Download** saves a separate copy on your device.

Choose **Chat** or **Agent** in the composer on the desktop or web. On a paired installation, check the displayed provider before sending a task or steering a run. To request Agent explicitly, you can still type `Agent: Use the calculator to find 18% of 120`. When you reopen an existing conversation, check its mode before sending the next message.

When Agent is enabled, new owner chats start in Agent mode by default on updated clients. An older coordinator that does not advertise a default leaves new native chats in Chat mode. Clear **Start new chats in Agent mode** to prefer regular chat. Existing drafts keep their mode. During a [supervised screen session](control.md), the web workspace handles screen instructions separately. End screen sharing before trying the example above. Agent tools do not grant screen access. For a [reviewed button press](control.md#click-a-named-button), select the Mac coordinator and request control. Ask the person at the Mac to allow reviewed steps. Type `Agent: click "Compose"` using the exact title in the foreground app. Review the proposed press before confirming. Background agents and schedules cannot click buttons.

For an exact transfer of a calculator result, try `Calculate (45 + 22) × 8 and save the result to total.txt`. When the request contains just a literal arithmetic expression and an optional new text, Markdown or JSON filename, Luma can use **Calculate** and **Save text** directly with no model call. It checks the saved bytes against the calculator output. Choose a new filename to keep an existing file intact. Arithmetic uses floating-point numbers. Rounding instructions, formatted reports and multi-part tasks still use the model.

## Answer a live question

On the coordinator or in its owner web workspace, try `Ask me which audience to write for before drafting an introduction.` If the model asks for a detail, the original turn waits. Answer from that chat or choose **Decline** to end the request. A waiting turn does not keep calling the model. Other chats can continue. Refreshing the workspace can recover a pending request while the coordinator is still running.

The selected model receives your answer. Keep passwords, sign-in codes, keys and private material out of the field. The raw form and answer stay out of Luma’s saved run history. Model replies and saved files can still include what you tell it. **Stop**, steering, a provider change or a coordinator restart can retire the request. After a connection error, check the current request before sending again.

### Find chats waiting for you

Look for the waiting request in **Work in progress** or use the shortcut from another chat. Luma rechecks the chat and active turn before showing a question or acting on your decision. The shortcut keeps ordinary composer drafts in place. Reply in the chat where the request started. An unsent answer in a private prompt clears when you leave that review.

In the linked web workspace, requests that need you appear first in Conversations and Activity. Use **Review next** to return to one. If you turn on alerts in that tab, notifications omit the question and your answer.

The Mac activity indicator counts requests waiting for you separately from active work. Expand a finished run’s usage to see the time you spent on live requests. It is part of total elapsed time. Model time, tokens and estimated cost appear separately.

## Work in a live tab

In **Agent** on the coordinator or in its linked owner web workspace, select the coordinator under **Run on**. Check **Agent settings** for **Live browser available**. Luma looks for Chrome, Edge or Chromium on the graphical desktop. It needs no extension or separate browser account.

1. Ask for a specific outcome. Try `Use a live browser tab to open https://luma.kaikoh.io/ and expand “Which AI model does Luma use?” in Common questions. Hand me the tab, then summarize the answer when I hand it back.`
2. Check the website, machine and model in chat. Approving opens a temporary tab on the named computer. Website scripts run and can contact other sites. The selected provider can receive visible text and control labels.
3. Approve a proposed click, ordinary text entry or selection only if it matches your request. Check the actual site for actions that could change an account or send information. Luma checks that the control has not been replaced after review. A click alone cannot confirm what the website did.
4. Choose **Take over tab** during planning or on an action review. Luma discards the pending decision. Wait for **Your turn in Luma Browser**, then use that tab on the named computer. You can also ask the agent to hand you the tab. From another device, the chat is the control panel. It does not mirror the tab.
5. For sign-in or a site check, verify the address, enter details yourself while the agent is paused and return to a regular page on the approved site. Choose **Hand back to agent** only when you are comfortable sharing the updated visible content with your AI provider. If a page is still sensitive, decline. Luma asks again if it detects a private screen or another site. Detection is imperfect.
6. The agent reads the updated page and can continue the same turn. Ending the turn, choosing **Stop** or changing providers closes its temporary browser. Closing a tab invalidates its controls. Actions already sent to a site cannot be recalled.

Each live tab starts with separate temporary website storage. Luma never imports your everyday profile. You can ask to switch tabs, inspect visible controls, scroll, follow a same-site link or compare pages. The agent uses the main document. Sites that require another window, file transfer, a cross-site frame, WebSockets, private network access or a particular browser policy may need your personal browser. The interactive browser is available to the owner on the coordinator and its linked web workspace. Scheduled runs, shared accounts and installed peer chats cannot start it.

For a simple public article, use the reader below. Each turn uses one browsing mode. Once page content enters the task, the model can use that browser, calculator and chat workspace tools. Device actions and connectors require a fresh turn.

## Read a public page

Select the coordinator as the destination and try `Use Luma Browser to read https://example.com/ and summarize the page.` Review the address and provider in chat. If you approve, Luma opens a separate window on that computer. Each new address proposed independently gets its own review. Agent can follow links on the same site, open a related page in a new tab, find and highlight text, compare tabs, go back and close tabs. Ask it to report its findings in chat or save a file.

One chat at a time can have up to eight task tabs open. Luma closes them at the end of the turn. A tab closed or navigated by a person cannot be adopted again. The public reader uses installed Chrome, Edge or Chromium on a graphical desktop. It identifies itself to sites and reads anonymous, static HTTPS text up to 1 MiB per page. Scripts, forms, downloads, redirects, query strings and private sessions are outside its scope. After reading a public page, Agent can work with these tabs, the calculator and files in this chat. Start a fresh turn for device or connector actions.

### Take over a private step

Check the full address before choosing **Open site**. Use your own browser for sign-in or verification. **Hand back to Agent** resumes the original turn and shares only your decision. Luma cannot read your personal tab, inherit the sign-in or verify what you did there. A site that denies access with HTTP 401 or 403 stops automated reading for this turn. Decline an unexpected request.

To open a site in an installed browser directly, ask for that browser on an authorized machine. If Agent pauses for you there, choose **Continue** in chat when ready. Scheduled tasks and native peer chats do not offer live questions or Luma Browser.

### Finish a device step yourself

Choose one of your online devices in an owner Agent chat. If Agent needs you to do something in person, it can pause on that device. Read the request, check the machine and finish the step there. Choose **Hand back to Agent** in the original chat to resume. Decline anything unexpected. Your decision tells the model to continue. It cannot see your screen or verify that private step.

In an owner chat, eligible pending actions display the destination and exact value. Use **Approve once** to release the original action, **Take over** to cancel that proposal and handle it yourself, or **Steer** to change unfinished work. Handing back a manual step does not create a verified device receipt. Already-started work can still complete.

The signed-in workspace can offer a manual screen request on a device card or when taking over a public live tab. It rechecks the original target and grant. Private steps should be handled at the computer with sharing off. End screen sharing before handing back. For an independent task in a supported app, see [Run an app task](control.md#run-an-app-task).

## Write without a chat

Use [Notes](notes.md) to record a conversation with permission, collect timestamps and review AI suggestions. Choose a writing model separately for each coordinator. A preview only proposes text, even if the selected model also supports Agent tasks.

## Check a machine directly

In **Advanced**, choose a Mac or Linux machine to check tmux counts. Choose **Show names** for a fresh list. A paired computer needs an active approved screen session on the same account. Checks are read-only. Open **Advanced** from the desktop or the linked owner portal. Search within the displayed names and filter by attachment status. A session with several clients counts once.

In Chat or Agent, try **Is tmux running?** for counts. Then ask **Which ones are detached?**, **How many?** or **What are their names?** The follow-up uses the last verified check in this chat and requests a new result. A different machine, account or intervening topic breaks that link.

The view shows up to 48 names. If a session changes while the list loads, Luma reports a partial result. Close the view to clear the list. Changing accounts or hiding the page clears it too. These checks stay out of the conversation and use no AI tokens. They never attach to a session or retrieve terminal output. Owners can separately [attach in Advanced](install.md#attach-to-an-existing-tmux-session) to open a visible terminal. While attached, the screen session accepts manual input and blocks Agent screen actions.

Select your Mac or Linux coordinator and ask **What tmux sessions are running right now?** A new message makes one live check of the default server. A network retry of the same turn replays its result. The desktop and owner web workspace show a count first. Choose **Open sessions → Show names** to check up to 48 session names, window counts and attachment status. These checks require the coordinator owner’s account. They work from the linked web workspace and paired apps in either chat mode. The name list stays out of progress events and Luma omits the result from subsequent model context in that conversation. This check cannot read panes, send keystrokes, accept shell commands or list sessions for a schedule.

For fewer details, ask **How many tmux sessions are there?** to skip the name lookup or **Show only attached terminal sessions** to filter the list. A follow-up **Check again** in the same chat on the same coordinator refreshes the previous successful check. A different device or conversation cannot inherit it. You can also check sessions in **Advanced**.

Ask **Show CPU usage** for a live resource reading on your selected machine or **What model are you using?** to see the provider for the current mode. These direct checks use no model tokens. AI-generated actions still follow the configured tools and the destination’s grants.

### Check Agent access

In an owner chat, type `/tools` or ask `What tools can you use?`. This reads the coordinator’s current settings. It shows the provider and version, built-in tools by category, the number of approved MCP tools and the action count for the selected device. It makes no model call, performs no machine action and does not connect to optional tools. Availability can change when a connector goes offline.

New coordinator versions let the model decide how long a task needs. There is no fixed step count. A repeated action or a missing receipt can still pause a task. Stop and Steer stay available while Agent works.

A dot on the account menu means the web workspace has an update. Choose **Open latest workspace** to start a new tab. Unsent drafts stay in the original tab. Agent settings show which version the coordinator runs. Updating the browser leaves the installed coordinator unchanged.

## Skills and connectors

In **Agent settings → Skills & connectors**, check the provider next to each name. A scan can find supported skill folders, plug-ins and MCP settings installed for your user account. Review the label and enable only the routes you want to share with your selected Agent provider. An installation alone does not prove sign-in or access.

- **Luma skill** saves reusable writing or workflow instructions on this coordinator. Add a short name and plain instructions. For example, add a Weekly brief skill and ask Agent to use it on a report. Never store secrets in a skill.
- **Via another AI** identifies the assistant that owns the skill or connection. Luma prepares a request and waits in chat. Review it in that assistant and return a non-sensitive result. This route does not import the other assistant’s account or send the request automatically.
- **Direct MCP** tools use a server the owner registered on the coordinator. Approve the specific compatible tools before use.

For names shared by multiple providers, specify the provider in the request. Owner routes are separate from scheduled work and shared machines. Disabling a route in Luma does not uninstall anything from the other AI.

## Choose the model and tools

The pool owner can configure Agent on the coordinator or in an owner-linked web workspace. Check the pool and coordinator name before saving. The choice applies to **all clients linked to this pool’s owner account**. A member account cannot use or configure Agent even if the owner shares a machine.

An enabled local model makes Agent available by default. Choosing an external model for Agent requires confirmation. The provider can receive excerpts of tool results, including notes and machine details.

1. On the coordinator, open **Settings → Agent settings** and expand **On this computer**. In the portal, open **Workspace settings → Configure Agent** and expand **On the coordinator**. Check the last scan time. After installing a client or starting a model server, choose **Scan this computer** or **Scan coordinator**. Both check the computer hosting Luma. Discovery does not send a chat prompt or verify a provider account.
2. Turn on **Allow Agent for the owner account**. Choose a model or assistant. A **Native agent · External** choice requires separate consent for its planning tools. Add credentials, model endpoints and trusted servers on the coordinator.
3. Review all available built-ins. Choose any additional tools from registered MCP servers you trust. Review what the provider can receive, confirm access and choose **Save Agent settings**.
4. Reopen Agent settings and choose **Check connection** if you want a live test. This sends one fixed prompt to the enabled, saved provider. It includes no chats, files or Luma tools. An external provider may charge for the check. Luma requests cancellation after 20 seconds and never retries automatically.

A successful check means the model replied in the format Agent needs. It does not test individual tools or machine permissions. If the check fails, verify the sign-in or model on the coordinator and scan again. **Usage** lists each check under **Provider check**. Missing token counts and unknown prices can occur even when a provider charges for a request.

To turn it off, clear the owner-account switch and choose **Disable Agent**. Saving settings or registering or removing a server stops running Agent tasks. Actions already sent to a device can still finish. If another owner client saved changes while the portal was open, choose **Reload settings** and review the latest permissions before saving.

### Follow a long-running task

Open the chat that started the run on the desktop, in a paired browser, or in the linked workspace. While Agent is working, the chat shows the current stage, elapsed time, machine and recent progress. The coordinator sends these updates as work changes. When you return, the chat can catch up on missed changes. The final answer arrives when Luma verifies the turn. This is a stream of activity. Model reasoning, raw tool arguments and partial drafts stay out of it.

Keep the coordinator awake and online. You can close the browser without cancelling a run. **Stop** cancels work that has not started. **Pause** is available at verified boundaries. **Steer** replaces unfinished work with new instructions. If the coordinator restarts, check the last confirmed work before using **Continue**. A missing receipt means the action could have run. Check the destination before retrying.

On mobile and Windows, the visible conversation follows live updates in the foreground. Switching away disconnects the progress reader. The coordinator keeps working. On return, the session can catch up and retrieve the result for that exact turn. Older coordinators can still provide regular status updates.

**Total run time** includes model calls, time in the queue, tools, machine receipts and time waiting for a person. **Model time** adds up only the model attempts. Each turn counts attempted tool steps separately from planning rounds. For a long run, the counter continues past 32 while Luma retains details for the most recent 32. Smaller screens can show fewer details.

### Check what was delivered

For requests such as `Use the calculator and save results.json and summary.md`, chat shows how many of the explicit checks have been verified. The coordinator updates these counts as tools return. Desktop and web show up to eight checks in detail. Receipts for calculations, device actions, machine inspection and named saves count even if the original step has left the recent activity list. A requested follow-up edit needs a fresh save.

Quote a filename that includes spaces, for example `"Project notes.md"`. Luma verifies the digest of a saved file. For a requested JSON output it checks that the saved text is one complete JSON value. For a requested CSV it checks quoting and consistent row widths. An invalid write leaves the previous version in place so Agent can repair the output. You can still import incomplete text for editing.

These checks cover recognized instructions. A receipt can confirm that a device opened an app, for example. It cannot tell you whether a report is accurate or the work meets your goals. Inspect the result and use **Continue** when offered to address remaining issues.

### Follow work while away

Both options are off by default. They work independently.

- In the **Luma** menu, turn on **Keep Mac awake during Agent work**. This can use extra power. Luma prevents idle system sleep while the coordinator reports active Agent work. It releases the request during approval-only waits, after Stop or completion, or when it loses contact with the coordinator. Display sleep and screen locking stay unchanged. This setting does not wake a sleeping Mac for a future schedule.
- In **Workspace settings**, turn on **Agent task alerts** and give the browser permission. Leave this tab open. When it is hidden, Luma can alert you to completion or a request for review for known Agent tasks and schedules in this pool. Notifications omit chat titles, machine names and task details. Opening one checks access again. You can turn off alerts at any time. Reloading, signing out or changing pools also clears the choice.

Alerts require a secure browser with notification and Web Locks support. A sleeping computer or suspended tab can delay or prevent an alert. Check the chat for the latest result. Luma uses no push service.

### When the model is busy

Chat and Agent turns share the coordinator’s model one call at a time. Waiting chats get their turn in order. A busy model no longer causes another chat to time out after one minute. Stop or steer a queued turn from the conversation.

If a provider explicitly rejects a planning request with HTTP 429 and asks for a wait of up to 120 seconds, Luma can retry that decision twice. Chat shows the delay. Other chats can use the model during the wait. The retry never repeats a tool call or sends a machine command. Each attempt appears in usage, and the provider may charge for attempts. A missing delay, partial response, reported usage or timeout rules out automatic retry.

### How a run finishes

The model chooses among capabilities available for this task and machine. Luma verifies requested saves, calculations and device receipts before reporting completion. It continues while there is useful work, with no fixed step count or overall time limit. The activity view keeps the latest 32 attempts and counts the entire run. Individual provider requests and device handoffs have timeouts. A missing permission, unavailable service, repeated action or lack of progress can interrupt a run. Check the receipts before you continue.

**Paid providers can keep charging while the browser is closed.** Use **Stop** to cancel pending work. Check Usage for the calls already made.

On upgrade, Agent ignores previous manual step limits and selections of built-in tools. Saved provider choices, explicit regular-chat preferences and disabled Agent settings persist. Schedules with an old manual limit or a different set of tools pause for a fresh review. Local MCP servers still require explicit permission for each tool.

### Available providers

| Model choice | What to expect |
| --- | --- |
| Current model | Uses the coordinator’s active [AI provider](ai.md), including Apple Intelligence where available. |
| Local Ollama | Choose an installed model exposed by the local service. A listed model may still struggle with tool selection. |
| LM Studio and llama.cpp | Start a compatible server on this computer. Luma checks the model lists on ports 1234 and 8080. Choose an available text model. Check the service settings first. Luma treats these providers as external because a local endpoint can forward data. Costs may be unknown. |
| Desktop apps | Discovery can find standard installations of Claude, Codex, Gemini, ChatGPT, Ollama and LM Studio. A desktop app alone cannot grant access to its chat account. |
| Saved external connection | Choose a connection configured in **Settings → AI provider**, including a custom Ollama endpoint. Agent can use a different model from regular chat. |
| Claude Code | The text-only option uses a compatible native installation on macOS or Linux. Luma disables model tools and user customizations. Administrator-managed hooks can still run. |
| Native agents | On supported Macs, **Codex agent**, **Claude Code agent** and **Gemini agent** can use their own planning or to-do tools in a temporary workspace. Luma validates and performs the file and machine actions you permit. These options use the installed client’s provider account. See [installation requirements](agent-cli.md#native-agents-on-mac). |

## Schedule Agent tasks

### Start in chat

In Agent mode on the coordinator or in your linked web workspace, try `Every Monday at 8:10 am UTC, summarize my meeting notes`. You can also name an eligible machine, for example `On Studio, every day at 9am, open Calendar`. For supported timing phrases, the coordinator prepares a schedule draft locally. It makes no model call, runs no command and creates no schedule yet.

For less structured requests, the selected model may suggest a schedule as its first reply. For example, try asking for a regular Friday wrap-up of your notes. The provider can charge for that decision. Review the task and timing carefully. Luma keeps the selected machine fixed, checks the time locally and ignores any claim from the model that the schedule was saved. An existing schedule cannot create another schedule.

1. On the latest reply, choose **Review schedule**. A chat draft stays with the original sender and machine. Starting a new turn in that conversation supersedes the draft.
2. Check the time zone, first run and repeat frequency. Supply a start time if it is missing or already past. Edit the task and schedule name as needed.
3. Review the selected provider, tools and charges. Confirm access and save. A saved draft cannot be submitted again. If the reply is lost, check **Schedules** before making another one.

To change the machine, make a new request. For a custom time or a request that Luma could not parse, open **Schedules** and set it directly. Put the timing first when dictating a note or clipboard command to keep its contents separate from timing.

### Start in Schedules

On the coordinator or in the linked owner workspace, open **Schedules → Schedule Agent task**. Each occurrence starts a fresh Agent conversation. It uses the reviewed model and tools without borrowing files or conversation history from other chats.

1. Give the task a name. Describe a self-contained result, for example `Check the available machines and write a short capacity report in capacity.md`.
2. Choose a machine you own. Agent runs on the coordinator. The selected machine is the only destination for device actions and app lookup. Every machine action from a scheduled Agent needs review. For previously approved fixed steps, use a regular routine.
3. Choose the first run, time zone and repeat frequency. Review the provider and tool list. External providers can receive task data and tool results. Every occurrence can incur charges, even when the browser is closed. Confirm access and save.
4. Open a run from its schedule or **Work in progress**. The conversation shows the original instruction, live activity, final response and usage for that run. Opening it never submits the task again. **Stop** ends the current turn. **Pause schedule** stops future occurrences. Removing a schedule leaves work already in progress alone.

Keep the coordinator awake and online. A missed period produces at most one catch-up run. If the same schedule is already running, its next occurrence is skipped. If six chats are busy, a due task waits for space. The oldest due time gets priority. If the coordinator restarts during work, the interrupted turn needs review. Luma never replays it automatically.

Each schedule shows up to 12 recent occurrences. Completed run summaries report elapsed time, attempted steps, tokens and estimated cost for the original scheduled turn. Follow-ups remain separate. Missing prices and missing token counts are marked unknown. The coordinator keeps a separate window of 32 scheduled turns per sender so frequent tasks don't displace interactive chats. After a turn expires or you delete its chat, a history entry can remain without an available conversation. Save important results before they expire.

Changing Agent settings, connections or tools can pause a schedule. Use **Edit** to review the new permissions, then **Resume**. A removed destination needs a new schedule. Create a new schedule to change the task or its target.

## What the tools can do

| Group | What Agent can use |
| --- | --- |
| Workspace | List, save, edit, search, read and verify text files belonging to this sender and chat. Agent has no general file browser or terminal. |
| Analysis | Calculate arithmetic expressions or filter, sort, group and summarize a CSV or flat JSON table. **Query a table** can also create a new CSV or JSON result. |
| Machines | Inspect permitted devices and their reported resources or request a supported action on an online device. |
| Connectors | Search supported application names on an online machine you own, search the coordinator’s Luma notes, list this sender’s schedules, or discover Shortcut names on a Mac coordinator. The owner can also enable tools from trusted local servers individually. |

When Agent reads long text files, each page shows how far it got and where to continue. A model can request another page without skipping a character or splitting an emoji. Repeated paragraphs at different offsets count as progress. The model decides when to stop reading. Ask for a specific detail from the end if it matters to your task.

For a long list of devices, applications, notes, schedules or Shortcuts, Agent can ask for additional pages. Progress shows the range returned and the current total. The underlying list can change between requests. For an exhaustive report, ask Agent to check every page. Note search returns a short excerpt around the first match in each note. Your selected provider can receive these excerpts.

### Add a local connector

On the coordinator, use **Local MCP servers** in Agent settings to register a Model Context Protocol server you already run and trust. Enter a name and a Streamable HTTP address such as `http://127.0.0.1:8200/mcp`. Luma accepts only loopback hosts with explicit ports from 1024 to 65535. It does not start the server, import another app’s credentials or follow redirects. The owner portal can select already registered tools. Server addresses and registration controls remain on the coordinator.

Confirm trust and choose **Register server**. Review the discovered tools under **Connectors**, select the ones you want and save Agent settings. Registration alone grants no tool permission. Luma accepts only tools marked read-only with supported flat input fields. **The server itself must honor that declaration.** It receives the arguments sent to it and can use its own connections and access rights.

You can register up to six servers. A changed tool description, schema or annotation requires a fresh scan and approval. Removing a server revokes its tools. The built-ins remain available.

## Review progress and device actions

Open **Activity → Work in progress** on the coordinator or in the web workspace to see active conversations. Pick a row to return to the chat or review its next step. If a device is near its reserve, an eligible single device command can offer a second destination. Confirm the machine or discard the request. A named target or saved destination stays fixed. A workflow that is already running stays on its assigned machines.

Watch the step list and check **Activity** for the destination and receipt. The Windows app shows the latest three steps. Each approved tool can run during the task without another prompt, subject to device review rules.

- An eligible action that matches your explicit request and chosen destination can run immediately on a machine in your account. This includes the coordinator itself in Agent mode.
- Agent can also choose app launches, timers, volume and window controls on your own eligible machines. Other new requests, such as a model-generated URL or note, need review. Check the exact machine and arguments. Use the review control in chat when offered or review the request on its destination. Shared devices require a grant and review. Apple Shortcuts always require review.
- An unapproved device request can wait for a person for up to 24 hours. A granted handoff still expires after one minute if unclaimed. Luma waits up to four minutes for a receipt after handoff. A missing, declined or failed receipt interrupts progress. A successful receipt describes what the device confirmed. For example, opening a web link confirms a handoff to a browser.

### Work across machines

Try `On Studio, open Calendar then on Desk PC, set a 5 minute timer` with names that match your devices. Luma checks both destinations, installed capabilities and saved routing rules before starting a fully recognized list. Put a free-form note or other text last. Luma sends the next request only after the previous device reports success. If the second device becomes unavailable, the first result stays in chat. The list stops without automatically replaying it.

If you choose a remote device for an open-ended task, Agent uses that selection for device actions and app searches. A provider cannot replace a selected remote device with a different one. You can explicitly name a destination in the request. The coordinator still runs the model and holds chat files. A device action reaches the chosen machine through the existing authorized connection. Check the exact proposal in chat or Activity before approving. Someone else’s machine requires that owner’s grant and review.

**Stop** withdraws pending work. **Steer** replaces the unfinished task with new instructions. Neither undoes completed changes. An action already running can still finish. After an interruption or coordinator restart, check Activity and the workspace before repeating a request.

### Pause a task

On the coordinator, web or Windows, choose **Pause** while Agent plans its next step. This option appears after verified work, between tools. The coordinator marks the turn as paused, requests cancellation of the model call and discards any late instructions. A provider may still charge for that call.

Look for **Paused** in the conversation before closing the app. If the next action has already started, check its receipt and try again when Pause returns. When you are ready, choose **Continue**, review the follow-up and send it. You can leave a paused chat and return later, even after the coordinator restarts. **Stop** ends a running task without saving a continuation.

### Continue an incomplete task

Open **Activity → Ready to continue** on the coordinator or [Activity → Ready to continue](https://luma.kaikoh.io/workspace#activity) in your linked web workspace. Each entry opens a conversation for review. Checkpoints are separate from running work. The list only includes available machines and the latest confirmed turn from a chat retained on this client. If an entry disappears, check that you are in the original pool and that the machine is online.

When Luma can safely reuse verified work, **Continue** appears on the latest incomplete Agent turn. For example, a task might save a table and lose the connection to its provider before writing the summary. Check the saved file and receipts first.

If the coordinator restarts while a model is planning the next step, Luma can keep the last verified checkpoint. A timeout or provider quota error can also leave one. Reopening the app does not submit another prompt. Wait for the original prompt and result to sync. A missing prompt, an unconfirmed write or an action awaiting a receipt prevents recovery through this path. Stopping a run deliberately ends it.

1. Reopen the same conversation in the app or web workspace that started it. Keep the original machine selected.
2. Choose **Continue**. The coordinator and native apps open a separate follow-up review. Check the original task, target and provider. The portal prepares an editable message in an empty composer and preserves any existing draft. Edit the message, for example `Use the saved table and write just the missing summary.`
3. Check the current Agent provider, tool permissions and machine. Choose **Send** to start a new turn. Opening Continue alone runs no tools.

The coordinator brings forward the original goal, earlier follow-ups and retained evidence. It checks saved files again and guards against repeating verified actions. Your follow-up can refine what remains. Changing Agent settings while reviewing a continuation requires a fresh review. If an action is unresolved, the checkpoint is stale or **Continue** is absent, check **Activity** and the receiving machine before requesting more work.

## Files, privacy and usage

Agent saves UTF-8 text in the coordinator’s private profile under `agent-workspaces`. Each chat can hold 16 flat `.txt`, `.md`, `.csv` or `.json` files, up to 64 KiB each and 256 KiB total. The coordinator reads each saved file back and checks its SHA-256 digest. This verifies storage integrity. Review the content for accuracy before using it.

Open **Chat files** on the coordinator dashboard or in the linked web workspace to find files from earlier turns. This works after returning to ordinary chat or turning Agent off. Search by filename and choose **Refresh** for recent edits. Opening the list requests names, sizes and checksums only. Select a file to request its contents. Luma checks the downloaded text against the size and SHA-256 checksum in the list before showing, copying or saving it. If it changed, refresh the list before opening it again. These actions do not ask the model to run.

Select a file to preview, copy or download it. Return through the same pairing and chat. Another installation on the owner account has its own workspace. Browsers using the same linked pool share that web pairing.

The model can receive recent conversation context, machine identifiers, file names, tool descriptions and excerpts of tool results. These can include note text, file content and device receipts. Keep secrets out of prompts and connected sources. Best-effort redaction when saving files cannot prevent earlier processing by a model.

**Usage** tracks Luma’s model calls for the chat and account. One Agent turn can make several calls. Some explicit commands use none. A native client may do additional work internally. Luma can only count what the client reports or estimate from the visible exchange. Review [usage limits](agent-cli.md#usage-and-limits) before relying on these totals.

Download important files before deleting a chat. In the portal, stop active work and use **Settings → Delete current chat** while the coordinator is reachable. The coordinator dashboard’s **Clear history** removes its inactive chats and finished receipts. Saved workspaces can also be removed as older chats drop out of coordinator history or a sender is unpaired. Downloads, changes on devices, provider records and usage totals have separate lifetimes.


## Compare days in Usage

Open **Usage** on the coordinator or in a linked browser. Under **Daily activity**, choose **7 days** or **30 days**, then **Tokens**, **Calls** or **Cost**. Tap or drag across the bars, use the previous and next buttons, or focus the graph and use the arrow keys. Home and End select the first and last visible day.

The coordinator uses UTC so the same account shows the same days in different time zones. A request counts when it starts. Each model call contributes tokens and cost on the day it finishes. A chat can cross midnight. The daily totals include provider checks. A failed call may still have usage.

Daily tracking begins with the first recorded activity on a coordinator running 0.6.3 or later. Earlier sessions remain in all-time totals. The chart marks earlier dates as **Not tracked**. A zero means a tracked day has no recorded usage for that metric. **~** marks an estimate. If prices or counts are missing, the chart shows a known subtotal plus unknown usage when available. It keeps up to 30 UTC dates per account, with no message contents or chat identifiers in these records.

### Add a file to an Agent chat

In a completed conversation that has used Agent, open **Chat files → Add file** on the coordinator or in the linked owner web workspace. Select a TXT, Markdown, CSV or JSON file in UTF-8 up to 16 KiB. Review the filename and size, then choose **Add to chat**. The original stays on your device. There is no model call until you send a request. The coordinator stores a private copy for this chat. File names and content can reach your chosen provider during future Agent tasks, including an external provider. Leave out private credentials and only add files you trust. Detection of sensitive values is incomplete.

1. To try it with your own numbers, export a small usage report below and add it to a chat.
2. Select **Agent** and ask `In the daily CSV, filter coverage to tracked and sum model_calls. Which date had the most calls?`
3. Check the steps and compare the answer with your CSV. You can also analyze a small flat JSON array or ask about notes with **Read text** enabled.

The owner must have Agent enabled. To start from an empty chat, send a first Agent request such as `List the files in this chat.` and wait for it to finish. File selection is unavailable while the conversation is running, waiting for a decision or paused. Luma checks the current turn, permissions and settings before saving. Existing names cannot be replaced by an import. If you lose the connection, refresh **Chat files** before trying again. To keep a version unchanged, retain the original on your own device. A later task with editing permission can change the copy.

### Ask about a saved file

Open a saved text file or table in a completed chat on the coordinator or in its linked owner workspace. Choose **Ask Agent**. Luma checks the saved version against the preview and prepares a question in the same chat. Type to replace the selected summary request. Review the task and provider before sending. The shortcut leaves an existing draft intact and never sends a question on its own.

The draft refers to the whole file by name. Filters, column choices and sorting in the preview apply to the preview only. An edited file can change after you prepare the question. Reopen the preview if you need to check the latest version before sending. A model may receive file contents when you send a question.

For a CSV with columns named team and hours, try asking the following.

> Group the rows by team. Sum hours for each team and save the results to totals.json.

**Query a table** groups by one column and can calculate a count, sum, mean, minimum or maximum. It filters, sorts and applies any row limit before grouping. Groups appear in the order of their first matching row. Each group uses the exact value in that column. A numeric value and the same digits in a JSON string count as different groups.

Agent can page through a list of files, literal text matches and table rows. A search returns one excerpt per matching line. To verify a large result, ask for the total and a saved CSV or JSON copy. A saved query includes all rows of the requested result even if the model only previews one page.

### Check a table without a model call

Open a verified CSV or flat JSON file in **Chat files** or in an Agent reply. Supported files open in **Table**. Choose **Text** for the original, including spacing and quotation marks. The preview runs on your device. Searching, sorting and changing pages make no Agent requests.

- **Search rows** looks across every column. It ignores letter case and accents. Choose **Match whole cells** to separate a value such as `tracked` from `untracked`. Press Escape in a nonempty search to clear it.
- Select a heading to sort ascending, select again for descending, and once more for file order. Blank cells stay last when sorting. Scroll sideways for more columns.
- Select a numeric column to see its count, sum, minimum and maximum across all matching rows. A page holds up to 20 rows. The summary skips blank values and shows how many were skipped. A mixed text column may have no summary.
- **Copy** and **Download** use the entire original file. Searching and sorting leave the contents intact.

Use a comma-separated file with a header row or a JSON array of objects with the same keys. The table can show up to 1,000 rows and 64 columns. Unsupported shapes and ambiguous headers open as text. In a usage report, check **coverage**, **token_status** and **cost_status** before interpreting a sum. Missing prices and partial days mean a displayed total can be incomplete.

### Export a daily usage report

In **Usage → Daily activity**, choose **7 days** or **30 days**, then **Export CSV**. The Mac app opens a Save dialog. A browser starts a download. Luma prepares the file locally from the daily counters already displayed. The selected range ends on the coordinator’s current UTC date. Every export includes tokens, calls and known USD costs regardless of the selected chart metric.

- Each date has one row. Untracked dates have blank counters. A tracked day without activity has zero counts.
- The input total includes cached input and cache writes. Adding those columns to the total would count tokens twice.
- A **reported** cost comes from the provider. A **mixed** cost combines provider amounts with estimates from configured rates. A partial amount includes only the known subtotal. An unknown amount is blank. A local-only day has no external price and shows zero USD. Estimates can differ from a provider’s bill.
- No message text, session titles, model names, account details, machine identifiers or credentials are included. Treat the report as private since the dates and amounts can reveal your activity.

## Find the conversation behind a charge

In **Usage → Recent sessions**, enter a word from a title, a model name, a category such as `Provider check`, or a combination. A chat that used more than one model can match any of them. Open a row to see its breakdown. Choose **Open chat** to return to a conversation that is still in this workspace. Opening the chat does not send a prompt.

Search uses the most recent 250 entries for the current pool account. It runs on this device and excludes message bodies and unsent drafts. Titles and links appear only for matching conversations in this sender’s available history. A cleared chat or another device’s entry can still contribute to your account totals.

## Read the usage for one run

Select the usage meter in a chat to see **This conversation**. The **Latest turn** breakdown covers only the most recent Chat or Agent request when its receipt is available. Reported costs count once, even if a provider returns both tokens and a price. A late report can update a stopped turn without restarting its work. For an individual agent run, open **Agent activity** in the web workspace or expand **Run usage** in the app. On Windows, choose **Details** for the latest Agent turn. Counts update after each model response and cover just this turn. A continuation starts its own count. The chat totals include both turns. Opening a chat or recovering an existing turn does not repeat the model request.

Model time measures calls to the model. Waiting for a device, approval or a free slot can make a task take longer. The cache breakdown is part of input. An estimate means some counts were inferred or costs came from configured rates. If a provider omits a price, Luma shows unknown spend or a known subtotal. An action routed directly to a machine may finish without a model call.

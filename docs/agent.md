# Work with Agent

Keep the coordinator awake and online. You can close the browser while work continues.

[Set up a model](#choose-the-model-and-tools) · [Connect tools](#skills-and-connectors) · [Control a device](#work-across-machines) · [Schedule work](#schedule-agent-tasks) · [Check usage](#read-the-usage-for-one-run)

## Try a small task

1. Start a chat and check the provider and destination.
2. Ask `Calculate (45 + 22) × 8 and save the result to total.txt`.
3. Open the file in the reply. Check that it contains **536**. Choose **Download** to keep a local copy.

The selected model can use the calculator and file tools during a task. Luma verifies the saved bytes.

Owner chats use the configured agent automatically. For machine tasks, a supported native agent can use its existing tools and permissions. Luma handles app actions. See [screen control](control.md#work-together-on-screen) to work in an app window.

## Answer a live question

On the coordinator or in its owner web workspace, try `Ask me which audience to write for before drafting an introduction.` If the model asks for a detail, the original turn waits. Answer from that chat or choose **Decline** to end the request. A waiting turn does not keep calling the model. Other chats can continue. Refreshing the workspace can recover a pending request while the coordinator is still running.

The selected model receives your answer. Keep passwords, sign-in codes, keys and private material out of the field. The raw form and answer stay out of Luma’s saved run history. Model replies and saved files can still include what you tell it. **Stop**, steering, a provider change or a coordinator restart can retire the request. After a connection error, check the current request before sending again.

### Find chats waiting for you

Select the request banner to return to the chat. When multiple requests are waiting, choose one from the list. The banner also covers running tasks in archived chats. Luma rechecks the active turn before showing a question or acting on your decision. The shortcut keeps ordinary composer drafts in place. An unsent answer in a private prompt clears when you leave that review.

During a call, Luma can read a follow-up question from the current task and listen for your answer. For approvals or browser handoffs, the microphone pauses while you review the request on screen. Closing the panel keeps the call connected. Use **End call** to hang up.

In the linked web workspace, requests that need you appear first in Conversations and History. Use **Review next** to return to one. If you turn on alerts in that tab, notifications omit the question and your answer.

The Mac activity indicator counts requests waiting for you separately from active work. Expand a finished run’s usage to see the time you spent on live requests. It is part of total elapsed time. Model time, tokens and estimated cost appear separately.

## Work in a live tab

In an app or portal chat, choose **Use browsers** above the message box. Reopen a tab or choose **New browser**. To start outside chat, use **Remotes → Browsers**. Choose an online computer and enter a public HTTPS address. Keep private links and sign-in codes out. The computer must stay awake and online. Its monitor can be off.

**Default browser** sends the link to the selected machine. Manage the tab in that browser. The link is saved in machine action history. Opening it grants no page access to Luma. To share a browser profile with Luma, connect **Beam**.

Choose **Inside Luma** for a remote preview. The computer needs a default provider for agent chats and an installed browser. Luma looks for Chrome or Edge on Mac, Windows and Linux, Chromium on Mac and Linux, and Comet on Mac. It prefers the default browser when supported and shows the chosen app before opening a temporary profile. Your usual profile stays separate.

Browse before you start a chat. Follow supported links, select a search field or use **Back** and **Forward**. The address bar accepts pages on the same origin. If a redirect asks to change sites, check the new address first. To visit another site yourself, choose **New browser** above the preview. Switch between active Luma tabs there or choose **All** for the list. Browsing manually makes no model request and closing the tab leaves no chat.

To give Luma the tab, enter a task and choose **Hand to Luma**. The selected provider receives the task and current public page. From an existing chat, finish the current turn first. Luma continues in that chat. Starting from **Remotes** creates a new chat. Check the destination shown before handing over.

**Back to chat** leaves the tab open. Reopen it with **Use browsers**. After a successful task, Luma can return the public tab to **Remotes → Browsers**. Choose **Close tab** or say “close this tab” in the same chat on the same machine. If several tabs match, choose one in **Remotes → Browsers**.

If your machine goes offline before you start, Luma keeps the address and checks which other computers can run the browser. Choose the suggested machine or pick another one, then select **Open browser**. An active tab stays on its original computer.

**Start with a task** from chat.

1. Choose the coordinator or an online computer on your account that hosts agent chats. For a paired computer, select its own provider and update both installations.
2. Ask for an outcome. Try `Use a live browser tab to open https://luma.kaikoh.io/ and expand the first common question. Summarize the answer.`
3. In the original app or portal chat, check the machine, site and proposed action. Review the effect and any safer alternative. Approve a single action, decline it or choose **Take over tab**. Taking over cancels the proposed click.

Luma checks the owner, machine, provider and active request before showing a paired browser proposal. For changes such as deleting or publishing, the agent must explain the impact and a safer option. Your approval covers one action. A handback lets the agent inspect the result and continue. It never approves the next action.

An installed agent using its own tools receives the same instructions to pause for a decision. Its own permissions govern those tools. Luma cannot intercept every native command.

Choose **Use browsers** to review a proposed action and check the public preview. A preview can include a snapshot, text and available controls. A protected page may have no image. Check **Page details** for available information. Browser images stay out of chat history. If the target changes, check the latest page before proceeding. If an action could have run, verify the result before trying again.

**Take over tab** pauses the agent. Choose **Expand browser** for a larger view. **Back to chat** keeps control with you. Scroll, activate supported controls and fill ordinary public fields. **Text view** lists available controls. Controls expire after 30 seconds. If needed, use **Refresh browser controls** to load the latest view. Choose **Hand back to agent** when ready to share the updated public page with your provider.

**Private steps** open the public starting address separately in your own browser. Your sign-in and progress stay there. Luma receives your decision. Never enter secrets in chat or Luma’s viewer.

Some sites refuse access or rely on cross-site frames, additional windows, uploads, downloads or WebSockets. Use your own browser for those sites and private network pages. Luma’s viewer provides snapshots and supported controls. To use a full desktop on another computer, see [Remotes → Desktops](control.md#work-together-on-screen).

Keep Luma open and connected. Closing the app or losing access can end the session. Private pages and other task tabs close when the task ends. Stopped or failed tasks do not return a tab. Closing a tab cannot undo a website action. Older installations can require review at the destination. Shared accounts and schedules cannot start interactive tabs.

For a simple public article, use the reader below. Each turn uses one browsing mode. Once page content enters the task, the model can use that browser, calculator and chat workspace tools. Device actions and connectors require a fresh turn.

## Read a public page

Select the coordinator and try `Use Luma Browser to read https://example.com/ and summarize the page.` Review the address and provider. Each new address proposed independently gets its own review. Luma can follow same-site links, compare tabs and save findings in chat.

Each chat can have up to eight temporary tabs. Background chats run independently. Reader tabs close at the end of the turn. The reader identifies itself to sites and reads anonymous, static HTTPS text up to 1 MiB per page. Scripts, forms, downloads, redirects, query strings and private sessions are outside its scope.

### Take over a private step

Check the full address before choosing **Open site**. Use your own browser for sign-in or verification. **Hand back to Agent** resumes the original turn and shares only your decision. Luma cannot read your personal tab, inherit the sign-in or verify what you did there. A site that denies access with HTTP 401 or 403 stops automated reading for this turn. Decline an unexpected request.

To open a site in an installed browser directly, ask for that browser on an authorized machine. If Agent pauses for you there, choose **Continue** in chat when ready. Scheduled tasks and native peer chats do not offer live questions or Luma Browser.

### Finish a device step yourself

Choose one of your online devices in an owner Agent chat. If Agent needs you to do something in person, it can pause on that device. Read the request, check the machine and finish the step there. Choose **Hand back to Agent** in the original chat to resume. Decline anything unexpected. Your decision tells the model to continue. It cannot see your screen or verify that private step.

In an owner chat, eligible pending actions display the destination and exact value. Use **Approve once** to release the original action, **Take over** to cancel that proposal and handle it yourself, or **Steer** to change unfinished work. **Approve for this chat** is available for saving notes and opening public links. Check the scope shown beside the choice. It applies to matching requests on the same machine and, for links, the same site. The grant ends when you stop the task, archive or remove the chat, or restart Luma. Sensitive actions and workflow checkpoints still need individual review. Handing back a manual step does not create a verified device receipt. Already-started work can still complete.

For **Finish on your device**, use **Open desktop** or **Request screen** to work in chat when the selected computer supports it. A phone trust alert still needs your attention on the phone. Choose **I’ve done this · Continue** after completing the step. To change the instructions instead, send a follow-up. Luma keeps the step unconfirmed and starts a new turn in that chat. A queued message also sends when the agent reaches a manual wait. Questions and approval requests still require an explicit answer.

On the Mac running Luma, choose **Review on Mac** to check the exact app and button in the native confirmation. Bring the named app forward when prompted. System permissions and device trust stay with you.

During an approved app task session, a native agent can propose one ordinary button in the foreground app. Check the button and application in the review before approving. If Luma loses track of the window or cannot confirm the press, check the result in the viewer before acting.

The signed-in workspace can offer a manual screen request on a device card or when taking over a public live tab. It rechecks the original target and grant. Private steps should be handled at the computer with sharing off. An approved manual share can stay connected when you hand back. Automation stays off until a new grant. For an independent task in a supported app, [hand the desktop to Luma](control.md#run-an-app-task). Each handoff starts a new conversation. You can choose to save it before the task starts.

## Write without a chat

Use [Notes](notes.md) to record a conversation with permission, collect timestamps and review AI suggestions. Choose a writing model separately for each coordinator. A preview only proposes text, even if the selected model also supports Agent tasks.

## Check a machine directly

Select your Mac or Linux machine in Chat or Agent and ask to list, count or create a tmux session. The selected model chooses an operation. Luma returns a verified receipt and an **Open sessions** link. Only the owner can use this feature. Creating a session starts it empty, optionally with a name.

Use **Advanced** for a fresh list, attachment status and [terminal access](install.md#attach-to-an-existing-tmux-session). This view uses no model tokens. Existing session names, terminal contents and input stay out of model requests. The destination checks its current grant before responding.

### Check Agent access

Open **Settings → Luma intelligence** to see the selected provider and available connections. **Constellation** shows current resource use. You can ask Agent to check a machine during a task.

New coordinator versions let the model decide how long a task needs. There is no fixed step count. A repeated action or a missing receipt can still pause a task. Stop and Steer stay available while Agent works.

A dot on the account menu means the web workspace has an update. Choose **Open latest workspace** to start a new tab. Unsent drafts stay in the original tab. Luma intelligence shows which version the coordinator runs. Updating the browser leaves the installed coordinator unchanged.

## Skills and connectors

In **Luma intelligence → Skills & connectors**, check the provider next to each name. A scan can find supported skill folders, plug-ins and MCP settings installed for your user account. Review the label and enable only the routes you want to share with your selected Agent provider. An installation alone does not prove sign-in or access.

- **Luma skill** saves reusable writing or workflow instructions on this coordinator. Add a short name and plain instructions. For example, add a Weekly brief skill and ask Agent to use it on a report. Never store secrets in a skill.
- **Via another AI** identifies the assistant that owns the skill or connection. Luma prepares a request and waits in chat. Review it in that assistant and return a non-sensitive result. This route does not import the other assistant’s account or send the request automatically.
- **Direct MCP** tools use a server the owner registered on the coordinator. Approve the specific compatible tools before use.

For names shared by multiple providers, specify the provider in the request. Owner routes are separate from scheduled work and shared machines. Disabling a route in Luma does not uninstall anything from the other AI.

## Choose the model and tools

The owner’s choice sets the Constellation default. Finish current work first. Changing settings or adding or removing a server stops active agent runs. Actions already sent to a device may still finish.

1. Open **Settings → Luma intelligence** on the coordinator or **Settings → Luma intelligence → Models by feature** on the web.
2. Scan the coordinator, choose an available provider and check the data it receives.
3. Select any trusted MCP tools then choose **Use provider** or **Save changes**.
4. Optionally run **Check connection**. It sends a fixed prompt that may incur a charge. It checks the model’s response format. Test machine access separately.

Under **Native permissions**, choose a provider default or override it for Chat, Notes, Goals or Schedules. In a chat, the permission selector applies only to that conversation on that machine. [See how discovery works](ai.md#models-by-feature).

### Follow a long-running task

Open the chat that started the run on the desktop, in a paired browser, or in the linked workspace. While Agent works, expand the single progress line to see the current stage, machine, timing and recent activity. The coordinator sends these updates as work changes. When you return, the chat can catch up on missed changes. The final answer arrives when Luma verifies the turn. This is a stream of activity. Model reasoning, raw tool arguments and partial drafts stay out of it.

Type a follow-up and press Enter or **Queue** to send it after the current task finishes. You can queue one message per chat and switch chats. Keep the workspace open until it sends. Reloading clears the queue. If the task stops or its destination changes, review the draft before sending. For immediate changes, find **Steer** and **Pause** in **More actions** when available.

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
- In **Workspace settings**, turn on **Agent task alerts** and give the browser permission. Leave this tab open. When it is hidden, Luma can alert you to completion or a request for review for known Agent tasks and schedules in this Constellation. Notifications omit chat titles, machine names and task details. Opening one checks access again. You can turn off alerts at any time. Reloading, signing out or changing Constellations also clears the choice.

Alerts require a secure browser with notification and Web Locks support. A sleeping computer or suspended tab can delay or prevent an alert. Check the chat for the latest result. Luma uses no push service.

### When the model is busy

Chat and Agent turns share the coordinator’s model one call at a time. Waiting chats get their turn in order. A busy model no longer causes another chat to time out after one minute. Stop or steer a queued turn from the conversation.

If a provider explicitly rejects a planning request with HTTP 429 and asks for a wait of up to 120 seconds, Luma can retry that decision twice. Chat shows the delay. Other chats can use the model during the wait. The retry never repeats a tool call or sends a machine command. Each attempt appears in usage, and the provider may charge for attempts. A missing delay, partial response, reported usage or timeout rules out automatic retry.

### How a run finishes

The model chooses among capabilities available for this task and machine. Luma verifies requested saves, calculations and device receipts before reporting completion. It continues while there is useful work, with no fixed step count or overall time limit. The activity view keeps the latest 32 attempts and counts the entire run. Individual provider requests and device handoffs have timeouts. A missing permission, unavailable service, repeated action or lack of progress can interrupt a run. Check the receipts before you continue.

**Paid providers can keep charging while the browser is closed.** Use **Stop** to cancel pending work. Check Usage for the calls already made.

On upgrade, Agent ignores previous manual step limits and selections of built-in tools. Saved provider choices, explicit regular-chat preferences and any decision to disable the agent persist. Schedules with an old manual limit or a different set of tools pause for a fresh review. Local MCP servers still require explicit permission for each tool.

### Available providers

| Model choice | What to expect |
| --- | --- |
| Current model | Uses the coordinator’s active [AI provider](ai.md), including Apple Intelligence where available. |
| Local Ollama | Choose an installed model exposed by the local service. A listed model may still struggle with tool selection. |
| LM Studio and llama.cpp | Start a compatible server on this computer. Luma checks the model lists on ports 1234 and 8080. Choose an available text model. Check the service settings first. Luma treats these providers as external because a local endpoint can forward data. Costs may be unknown. |
| Desktop apps | Discovery can find standard installations of Claude, Codex, Gemini, ChatGPT, Ollama and LM Studio. A desktop app alone cannot grant access to its chat account. |
| Saved external connection | Choose a connection configured in **Settings → AI provider**, including a custom Ollama endpoint. Agent can use a different model from regular chat. |
| Claude Code | The text-only option uses a compatible native installation on macOS or Linux. Luma disables model tools and user customizations. Administrator-managed hooks can still run. |
| Native agents | On supported Macs, **Codex agent**, **Claude Code agent** and **Gemini agent** can perform machine tasks using their signed-in accounts, tools and existing permissions. They can work outside Chat files. See [installation requirements](agent-cli.md#native-agents-on-mac). |

## Workflows and goals

In **Workflows → New workflow**, connect **Human → Luma intelligence → Machine → Phase → Result**. Drag the nodes to arrange them. Select a node or arrow to edit it. Follow one continuous path. Add a phase or an instructed shape after each machine. Arrows set the order, even if you rearrange the drawing. An arrow’s label and instructions travel together to the next step. The last arrow into a blank Result describes what the previous step should return.

Every node and connector has an **Instructions** field. A text box or shape starts as a visual annotation. Add instructions and choose **Insert on arrow** to make it a step. Its label stays on the drawing. Lines and connections to visual annotations remain for readers only.

Choose a starting node and point at the destination to preview an arrow. Drag an endpoint to reconnect it or the middle handle to bend it. Resize shapes with the corner handle. Zoom in for detail or fit the whole workflow to the canvas. Backspace or Delete removes a selected item. While editing a label, those keys edit its text. Escape or a click outside the editor keeps a temporary draft in this workspace. Cancel discards it.

- Leave the first Human blank to start immediately after review. Add a question there or later to pause for an answer in chat. The workspace banner takes you back to pending requests.
- Give Luma instructions to run a step on the coordinator. A blank Luma node routes work without an extra model call. A blank Result returns the final reply.
- Machine instructions and AI defaults apply to its phases and instructed shapes until the next Machine, Luma or Result. Use **AI settings** for the provider, model, effort and permissions available on that computer. A step override applies once. Luma asks before using an available default if a saved choice is missing.
- Choose **Run workflow**, review the route and enter any input for this run. **Run in chat** starts the saved version. Each agent receives the numbered route with its current node marked, its own instructions and the previous result. The step receipt shows the same node number. If a computer disconnects before dispatch, reconnect it and approve a new check. A stopped or failed step ends the run.

Choose **PNG** for a picture of the full canvas or **JSON** for the workflow definition. Both work in the editor, on saved workflows and during review. The JSON includes shared instructions, named machines, AI settings, nodes and connectors. Read `route` for the path and `steps` for ordered tasks, handoffs and human questions. Unfinished paths export as drafts with a reason and no run steps. One-time run input and conversation history stay out of the file.

You can also ask Luma to create a workflow diagram in chat. Try “Create a workflow that drafts an outline on my Mac, asks me who the audience is, then rewrites it for that audience.” Open the saved diagram to edit or run it.

For a reusable prompt, choose **Instructions only**. Existing prompts still support **Use in chat**, **New goal** and **Schedule**. Each task keeps the copy you reviewed. Start visual workflows from **Workflows** so you can review their machine choices.

In **Goals → New goal**, choose a machine. Leave **AI provider** on **Machine default** or choose an available provider for just this goal. **Start goal** runs it immediately. Use **Schedules** to start later. **View chat** opens the agent conversation with progress, usage, steering and stop controls.

On a second desktop, choose a provider in **Luma intelligence** and pair with **Connect with AI**. The Constellation owner can see provider names and results, run chats and goals, approve browser actions and take over public task tabs. Change AI sharing in **Constellation → Manage connection**.

## Use references

In the coordinator dashboard or its owner portal, type `@` in an Agent chat, goal or new schedule. Select an item by name, or use the arrow keys and Enter. Choose its bold label to preview or remove it. Backspace just after a reference removes it.

- **Workflow** adds reusable instructions. **Tool** asks the agent to use an enabled tool if appropriate.
- **Note**, **Goal** and **Schedule** add context. Type `@note` followed by a search term. The picker only requests notes when you search Notes.
- **Machine** sets **Run on** to one eligible computer. In a goal, the provider list follows the machine. Machine actions need the existing permissions. If the computer disconnects, choose again.

Select each reference explicitly. Pasting a name cannot fetch private data. The provider and task history receive the reviewed copies. Open **Included references** in the sent message to check them. Later edits to the originals leave saved schedules unchanged. A prompt allows 2,000 typed characters and up to 10,000 with references.

## Schedule Agent tasks

### Start in chat

Select the machine first. Try `Every Monday at 8:10 am UTC, summarize my meeting notes`. Your model can suggest a schedule as its first reply. Luma checks the timing and keeps the selected machine fixed. Review the draft before saving. An existing schedule cannot create another schedule.

1. On the latest reply, choose **Review schedule**. A chat draft stays with the original sender and machine. Starting a new turn in that conversation supersedes the draft.
2. Check the time zone, first run and repeat frequency. Supply a start time if it is missing or already past. Edit the task and schedule name as needed.
3. Review the selected provider, machine and timing. Choose **Create schedule**. A saved draft cannot be submitted again. If the response is lost, check **Schedules** before creating another.

To change the machine, make a new request. For a custom time or a request that Luma could not parse, open **Schedules** and set it directly.

### Start in Schedules

On the coordinator or in the linked owner workspace, choose **Schedules → New schedule**. Each occurrence starts a fresh agent chat with its own history and files.

1. Describe a self-contained result. For example, try `Check the available machines and write a short capacity report in capacity.md`. The name is optional. You can insert a saved workflow, then edit that copy.
2. Check the selected machine. Agent runs on the coordinator and targets that machine. Exact eligible requests, such as starting a timer, can run automatically under its permissions. Other actions require review. Earlier Agent schedules retain their existing review policy until you save an edit.
3. Check the first run, time zone and frequency, then choose **Create schedule**. External providers can receive task data and tool results. Each occurrence can incur charges even when the browser is closed.
4. Open a run from its schedule or **Work in progress**. The conversation shows the original instruction, live activity, final response and usage for that run. Opening it never submits the task again. **Stop** ends the current turn. **Pause schedule** stops future occurrences. Removing a schedule leaves work already in progress alone.

Keep the coordinator awake and online. A missed period produces at most one catch-up run. If the same schedule is already running, its next occurrence is skipped. If six chats are busy, a due task waits for space. The oldest due time gets priority. If the coordinator restarts during work, the interrupted turn needs review. Luma never replays it automatically.

Each schedule shows up to 12 recent occurrences. Completed run summaries report elapsed time, attempted steps, tokens and estimated cost for the original scheduled turn. Follow-ups remain separate. Missing prices and missing token counts are marked unknown. The coordinator keeps a separate window of 32 scheduled turns per sender so frequent tasks don't displace interactive chats. After a turn expires or you delete its chat, a history entry can remain without an available conversation. Save important results before they expire.

Changing Luma intelligence settings, connections or tools can pause a schedule. Use **Edit** to review the new permissions, then **Resume**. A removed destination needs a new schedule. Create a new schedule to change the task or its target.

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

On the coordinator, use **Local MCP servers** in Luma intelligence to register a Model Context Protocol server you already run and trust. Enter a name and a Streamable HTTP address such as `http://127.0.0.1:8200/mcp`. Luma accepts only loopback hosts with explicit ports from 1024 to 65535. It does not start the server, import another app’s credentials or follow redirects. The owner portal can select already registered tools. Server addresses and registration controls remain on the coordinator.

Confirm trust and choose **Register server**. Review the discovered tools under **Connectors**, select the ones you want and save your changes. Registration alone grants no tool permission. Luma accepts only tools marked read-only with supported flat input fields. **The server itself must honor that declaration.** It receives the arguments sent to it and can use its own connections and access rights.

You can register up to six servers. A changed tool description, schema or annotation requires a fresh scan and approval. Removing a server revokes its tools. The built-ins remain available.

## Review progress and device actions

Open **Settings → History → Work in progress** on the coordinator or in the web workspace to see active conversations. Pick a row to return to the chat or review its next step. If a device is near its reserve, an eligible single device command can offer a second destination. Confirm the machine or discard the request. A named target or saved destination stays fixed. A workflow that is already running stays on its assigned machines.

Watch the step list and check **History** for the destination and receipt. The Windows app shows the latest three steps. Each approved tool can run during the task without another prompt, subject to device review rules.

- An eligible action that matches your explicit request and chosen destination can run immediately on a machine in your account. This includes the coordinator.
- Agent can also choose app launches, timers, volume and window controls on your own eligible machines. Other new requests, such as a model-generated URL or note, need review. Check the exact machine and arguments. Use the review control in chat when offered or review the request on its destination. Shared devices require a grant and review. Apple Shortcuts always require review.
- An unapproved device request can wait for a person for up to 24 hours. A granted handoff still expires after one minute if unclaimed. Luma waits up to four minutes for a receipt after handoff. A missing, declined or failed receipt interrupts progress. A successful receipt describes what the device confirmed. For example, opening a web link confirms a handoff to a browser.

### Work across machines

Try `On Studio, open Calendar then on Desk PC, set a 5 minute timer` with names that match your devices. Luma checks both destinations, installed capabilities and saved routing rules before starting a fully recognized list. Put a free-form note or other text last. Luma sends the next request only after the previous device reports success. If the second device becomes unavailable, the first result stays in chat. The list stops without automatically replaying it.

If you choose a remote device for an open-ended task, Agent uses that selection for device actions and app searches. A provider cannot replace a selected remote device with a different one. You can explicitly name a destination in the request. The coordinator holds chat files. A goal can run through the selected machine’s provider. A device action reaches the chosen machine through the existing authorized connection. Check the exact proposal in chat or History before approving. Someone else’s machine requires that owner’s grant and review.

In the Luma popup, open **Chats → New chat** to start a separate conversation. Finish your current draft first. Selecting another chat keeps your draft with its conversation.

Press **Esc** in the main chat to stop the current task. If a dialog, menu or Luma popup is open, Escape dismisses it and keeps the chat running. To go to Workspace Home, press **⌘⇧H** on Mac or **Ctrl+Shift+H** on Windows and Linux. Use **Alt+Shift+H** if your browser reserves the shortcut.

**Stop** withdraws pending work. **Steer** replaces the unfinished task with new instructions. Neither undoes completed changes. An action already running can still finish. After an interruption or coordinator restart, check History and the workspace before repeating a request.

### Pause a task

On the coordinator, web or Windows, choose **Pause** while Agent plans its next step. This option appears after verified work, between tools. The coordinator marks the turn as paused, requests cancellation of the model call and discards any late instructions. A provider may still charge for that call.

Look for **Paused** in the conversation before closing the app. If the next action has already started, check its receipt and try again when Pause returns. When you are ready, choose **Continue**, review the follow-up and send it. You can leave a paused chat and return later, even after the coordinator restarts. **Stop** ends a running task without saving a continuation.

### Continue an incomplete task

Open **Settings → History → Ready to continue** on the coordinator or [History → Ready to continue](https://luma.kaikoh.io/workspace/history) in your linked web workspace. Each entry opens a conversation for review. Checkpoints are separate from running work. The list only includes available machines and the latest confirmed turn from a chat retained on this client. If an entry disappears, check that you are in the original Constellation and that the machine is online.

When Luma can safely reuse verified work, **Continue** appears on the latest incomplete Agent turn. For example, a task might save a table and lose the connection to its provider before writing the summary. Check the saved file and receipts first.

If the coordinator restarts while a model is planning the next step, Luma can keep the last verified checkpoint. A timeout or provider quota error can also leave one. Reopening the app does not submit another prompt. Wait for the original prompt and result to sync. A missing prompt, an unconfirmed write or an action awaiting a receipt prevents recovery through this path. Stopping a run deliberately ends it.

1. Reopen the same conversation in the app or web workspace that started it. Keep the original machine selected.
2. Choose **Continue**. The coordinator and native apps open a separate follow-up review. Check the original task, target and provider. The portal prepares an editable message in an empty composer and preserves any existing draft. Edit the message, for example `Use the saved table and write just the missing summary.`
3. Check the current Agent provider, tool permissions and machine. Choose **Send** to start a new turn. Opening Continue alone runs no tools.

The coordinator brings forward the original goal, earlier follow-ups and retained evidence. It checks saved files again and guards against repeating verified actions. Your follow-up can refine what remains. Changing Luma intelligence settings while reviewing a continuation requires a fresh review. If an action is unresolved, the checkpoint is stale or **Continue** is absent, check **History** and the receiving machine before requesting more work.

## Files, privacy and usage

Agent saves UTF-8 text in the coordinator’s private profile under `agent-workspaces`. Each chat can hold 16 flat `.txt`, `.md`, `.csv` or `.json` files, up to 64 KiB each and 256 KiB total. The coordinator reads each saved file back and checks its SHA-256 digest. This verifies storage integrity. Review the content for accuracy before using it.

Use the paperclip → **Chat files** in the app or portal to find files from earlier turns. Search by filename and choose **Refresh** for recent edits. Opening the list requests names, sizes and checksums only. Select a file to request its contents. Luma checks the downloaded text against the size and SHA-256 checksum before showing, copying or saving it. If it changed, refresh the list before opening it again.

Use **More actions → Preview file** to view a PDF, media, text or data privately. Opening the viewer leaves the file out of chat history and makes no model request. Results from Luma still appear in the conversation.

Select a file to preview, copy or download it. Return through the same pairing and chat. Another installation on the owner account has its own workspace. Browsers using the same linked Constellation share that web pairing.

The model can receive recent conversation context, machine identifiers, file names, tool descriptions and excerpts of tool results. These can include note text, file content and device receipts. Keep secrets out of prompts and connected sources. Best-effort redaction when saving files cannot prevent earlier processing by a model.

**Usage** tracks Luma’s model calls for the chat and account. One Agent turn can make several calls. Viewing sessions directly in Advanced uses none. A native client may do additional work internally. Luma can only count what the client reports or estimate from the visible exchange. Review [usage limits](agent-cli.md#usage-and-limits) before relying on these totals.

Download important files before deleting a chat. In the portal, stop active work and use **Settings → Delete current chat** while the coordinator is reachable. The coordinator dashboard’s **Clear history** removes its inactive chats and finished receipts. Saved workspaces can also be removed as older chats drop out of coordinator history or a sender is unpaired. Downloads, changes on devices, provider records and usage totals have separate lifetimes.


## Check run settings

Expand **Run usage** on a reply or open **Usage** to see the model, reasoning effort and permissions recorded for that run. A plain value comes from the provider’s report. **Configured** means Luma supplied it. A value marked **CLI default** comes from the installed tool’s defaults at the time of the run. If the value is unavailable, you’ll see only **CLI default**. Older runs keep their original details.

Luma coordinates your machines, asks for decisions and checks results. The provider you choose supplies the reasoning. On a Mac with a supported Codex CLI, Luma reads the model, reasoning effort and supported sandbox mode locally. It keeps its own instructions and approval checks. A native task handed to Codex runs with that tool’s setup.

In the app or portal, open **Settings → Luma intelligence** to tune this provider. **Chat settings** overrides those choices for a conversation. Choose **Default** to follow the machine again. Run a scan to refresh the displayed values after changing your CLI settings. New planning calls check the profile again.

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

Search uses the most recent 250 entries for the current account. It runs on this device and excludes message bodies and unsent drafts. Titles and links appear only for matching conversations in this sender’s available history. A cleared chat or another device’s entry can still contribute to your account totals.

## Read the usage for one run

With a chat selected, open **Usage** in the sidebar and expand **This conversation**. The **Latest turn** breakdown covers only the most recent Chat or Agent request when its receipt is available. Reported costs count once, even if a provider returns both tokens and a price. A late report can update a stopped turn without restarting its work. For an individual agent run, open **Agent activity** in the web workspace or expand **Run usage** in the app. On Windows, choose **Details** for the latest Agent turn. Counts update after each model response and cover just this turn. A continuation starts its own count. The chat totals include both turns. Opening a chat or recovering an existing turn does not repeat the model request.

Model time measures calls to the model. Waiting for a device, approval or a free slot can make a task take longer. The cache breakdown is part of input. An estimate means some counts were inferred or costs came from configured rates. If a provider omits a price, Luma shows unknown spend or a known subtotal. An action routed directly to a machine may finish without a model call.

# Work with Agent

Keep the coordinator awake and online. You can close the browser while work continues. To let another AI app or command-line agent use parts of your Luma, see [connect another program](connector.md), including what each grant allows.

[Set up a model](#choose-the-model-and-tools) · [Connect tools](#skills-and-connectors) · [Control a device](#work-across-machines) · [Schedule work](#schedule-agent-tasks) · [Check usage](#read-the-usage-for-one-run)

## Try a small task

1. Start a chat and check the machine.
2. Ask `Calculate (45 + 22) × 8 and save the result to total.txt`.
3. Open the file in the reply. Check that it contains **536**.

## Answer a live question

If the model asks for a detail, the turn waits and shows a request card in the chat. Answer it or decline. Keep passwords, sign-in codes, keys and private material out of your answer. The model receives what you type, and replies and saved files can repeat it.

The **Waiting** filter in **Chats** lists the chats that wait for you. During a voice call, the microphone pauses while you review an approval on screen. Use **End call** to hang up.

## Approve actions

A request card shows the action, the machine and what will be sent. Choose **Approve** or **Decline**. On a note that Luma drafted in your own chat, **Approve for this chat** also lets later notes drafted there be saved without a new card. It ends when you press Stop in that chat, delete the chat, move to another computer or restore a backup. It covers no other action.

A device action that matches your own request on your own machine can run without a card. Opening a page, acting in a browser or an app, and requests from a connected program need your approval unless a [standing grant](connector.md#standing-grants) covers them.

## Work in a live tab

To let Luma work in a browser page, open one with **Open a page for Luma** in the browsers dialog, then ask about it in the chat. You can also attach a tab of your own browser with [Beam](control.md#work-in-a-browser-tab-with-luma-beam). Reading a tab and each action in it show a request for your approval.

While Luma works, the step in the chat can be watched. **Take over** pauses Luma and gives you the page. **Hand back** lets it look again and continue. **Private** hides the picture until you hand back. **Stop** ends the run. Handle passwords, sign-in codes and payments yourself. Closing a tab cannot undo what a site already did.

## Read a public page

Try `Read https://example.com/ and summarize the page.` Luma reads one public HTTPS page at a time, after you approve the address. Addresses with a query string are not read. Scripts, forms and signed-in pages are outside its scope.

## Write without a chat

Use [Notes](notes.md) to record a conversation with permission and review AI suggestions.

## Check a machine directly

Ask to check your machines, or to create an empty tmux session on one that supports it. Use **Advanced** for a fresh session list and [terminal access](install.md#attach-to-an-existing-tmux-session). That view uses no model tokens.

## Skills and connectors

In **Luma intelligence → Skills & connectors**, check the provider next to each name. A scan can find supported skill folders, plug-ins and MCP settings installed for your user account. Review the label and enable only the routes you want to share with your selected Agent provider. An installation alone does not prove sign-in or access.

- **Luma skill** saves reusable writing or workflow instructions on this coordinator. Add a short name and plain instructions. For example, add a Weekly brief skill and ask Agent to use it on a report. Never store secrets in a skill.
- **Via another AI** identifies the assistant that owns the skill or connection. Luma prepares a request and waits in chat. Review it in that assistant and return a non-sensitive result. This route does not import the other assistant’s account or send the request automatically.
- **Direct MCP** tools use a server the owner registered on the coordinator. Approve the specific compatible tools before use.

For names shared by multiple providers, specify the provider in the request. Owner routes are separate from scheduled work and shared machines. Disabling a route in Luma does not uninstall anything from the other AI.

## Choose the model and tools

Open **Settings → Luma intelligence**. **Planner** and **Machine agents** choose the models for thinking and for machine tasks, and **Models by feature** can override them for Chat, Notes, Goals, Schedules and Desktop. **For each machine** sets a choice for one computer. [See how providers work](ai.md#models-by-feature). Keys and server addresses are added on the coordinator.

### Follow a long-running task

The chat shows the steps of a turn, what each one did and its receipts. You can leave and come back. Type another message while a turn runs and choose **Queue** to send it afterwards, or send it as steering to change the unfinished work. **Stop** cancels work that has not started. An action already running can still finish, and completed changes are not undone.

If a connection drops or a result is unknown, check the destination before you ask again.

### How a run finishes

The model chooses among the tools that are available for this task and machine. A missing permission, an unavailable service or a lack of progress can end a run early. Check the receipts and saved files. They show what was done, not whether the work meets your goal.

**Paid providers can keep charging while the browser is closed.** Use **Stop** to cancel pending work and check Usage.

### Follow work while away

Both options are off by default and work independently.

- In the **Luma** menu on the Mac, turn on **Keep Mac awake during Agent work**. This can use extra power. It does not wake a sleeping Mac for a future schedule.
- In **Workspace settings** in the portal, turn on **Agent task alerts** and give the browser permission. Keep the tab open. Notifications omit chat titles, machine names and task details.

## Workflows and goals

In **Workflows → New workflow**, connect **Human → Luma intelligence → Machine → Phase → Result**. Drag the nodes to arrange them. Select a node or arrow to edit it. Follow one continuous path. Add a phase or an instructed shape after each machine. Arrows set the order, even if you rearrange the drawing. An arrow’s label and instructions travel together to the next step. The last arrow into a blank Result describes what the previous step should return.

Every node and connector has an **Instructions** field. A text box or shape starts as a visual annotation. Add instructions and choose **Insert on arrow** to make it a step. Its label stays on the drawing. Lines and connections to visual annotations remain for readers only.

Choose a starting node and point at the destination to preview an arrow. Drag an endpoint to reconnect it or the middle handle to bend it. Resize shapes with the corner handle. Zoom in for detail or fit the whole workflow to the canvas. Backspace or Delete removes a selected item. While editing a label, those keys edit its text. Escape or a click outside the editor keeps a temporary draft in this workspace. Cancel discards it.

- Leave the first Human blank to start immediately after review. Add a question there or later to pause for an answer in chat. The workspace banner takes you back to pending requests.
- Give Luma instructions to run a step on the coordinator. A blank Luma node routes work without an extra model call. A blank Result returns the final reply.
- Machine instructions and AI defaults apply to its phases and instructed shapes until the next Machine, Luma or Result. Use **AI settings** for the provider, model, effort and permissions available on that computer. A step override applies once. Luma asks before using an available default if a saved choice is missing.
- Choose **Run**, review the route and the request card. If a computer disconnects before a step is sent, reconnect it and approve again. A stopped or failed step ends the run.

Choose **PNG** for a picture of the full canvas or **JSON** for the workflow definition. Both work in the editor, on saved workflows and during review. The JSON includes shared instructions, named machines, AI settings, nodes and connectors. Read `route` for the path and `steps` for ordered tasks, handoffs and human questions. Unfinished paths export as drafts with a reason and no run steps. One-time run input and conversation history stay out of the file.

In **Goals → New goal**, say what should be reached and what shows that it is reached, then **Start**. Luma records each attempt and its evidence. When it is ready, check the evidence and **Accept** it, or **Stop** or cancel the goal. Choose a machine and leave **AI provider** on **Machine default** or pick another provider for just this goal. Use **Schedules** to start later.

## Use references

In the coordinator dashboard or its owner portal, type `@` in an Agent chat, goal or new schedule. Select an item by name, or use the arrow keys and Enter. Choose its bold label to preview or remove it. Backspace just after a reference removes it.

- **Workflow** adds reusable instructions. **Tool** asks the agent to use an enabled tool if appropriate.
- **Note**, **Goal** and **Schedule** add context. Type `@note` followed by a search term. The picker only requests notes when you search Notes.
- **Machine** sets **Run on** to one eligible computer. In a goal, the provider list follows the machine. Machine actions need the existing permissions. If the computer disconnects, choose again.

Select each reference explicitly. Pasting a name cannot fetch private data. The provider and task history receive the reviewed copies. Open **Included references** in the sent message to check them. Later edits to the originals leave saved schedules unchanged. A prompt allows 2,000 typed characters and up to 10,000 with references.

## Schedule Agent tasks

On the coordinator or in the linked owner workspace, choose **Schedules → New schedule**. Give it a name, choose what it starts, and either write what Luma is asked or pick a saved workflow. Set how it repeats (once, every few minutes, every day, every weekday or every week), the first run and the time zone. Choose what happens with a missed run: run the newest missed one or skip it. **Show the next runs** previews the times. Save it, then **Activate** it.

A schedule can be paused, run now, edited or removed, and a single upcoming run can be skipped. Removing a schedule leaves work that already started alone. A change to what a schedule may use can put it on hold until you activate it again. Keep the coordinator awake and online. Each run can incur provider charges.

## What the tools can do

| Group | What Agent can use |
| --- | --- |
| Your content | Search and read your notes, chats, workflows and Universes, and draft notes and workflows. |
| Files of a chat | List, read, search, save, edit and verify text files of that chat. There is no general file browser or terminal. |
| Analysis | Calculate, and query or save a CSV or flat JSON table. |
| Machines | See your machines, apps, Shortcuts and providers, and ask for actions such as opening an app or link, a timer, the volume, a window, the clipboard, a reminder or a Shortcut. |
| Web and screen | Read a public page, work in an open browser or Beam tab, replay a Beam workflow, and read or use controls of the app in front. |
| Added by you | Your Luma skills and the local MCP tools that you approved. |

A connected program has only what you grant it. See [what each grant allows](connector.md#what-each-grant-allows).

### Add a local connector

On the coordinator, use **Local MCP servers** in Luma intelligence to register a Model Context Protocol server you already run and trust. Enter a name and a Streamable HTTP address such as `http://127.0.0.1:8200/mcp`. Luma accepts only loopback hosts with explicit ports from 1024 to 65535. It does not start the server, import another app’s credentials or follow redirects. The owner portal can select already registered tools. Server addresses and registration controls remain on the coordinator.

Confirm trust and choose **Register server**. Review the discovered tools under **Connectors**, select the ones you want and save your changes. Registration alone grants no tool permission. Luma accepts only tools marked read-only with supported flat input fields. **The server itself must honor that declaration.** It receives the arguments sent to it and can use its own connections and access rights.

You can register up to six servers. A changed tool description, schema or annotation requires a fresh scan and approval. Removing a server revokes its tools. The built-ins remain available.

## Review progress and device actions

**Settings → History** ([portal History](https://luma.kaikoh.io/workspace/history)) shows requests, approvals and results. **Chats** shows the conversations that are running or waiting.

- An action on a shared machine needs that owner’s grant and review.
- An unapproved card waits up to 24 hours. A device card waits up to 15 minutes.

### Work across machines

Try `On Studio, open Calendar then on Desk PC, set a 5 minute timer` with names that match your devices. Choose a machine next to the message box or name it in the request. Each step goes to the machine that it names, over that machine’s authorized connection. Check each proposal before you approve it.

In the Luma popup, **Open full chat** opens the chat on the main page. Press **Esc** in the main chat to stop the current task. If a dialog, menu or the popup is open, Escape dismisses it first. To go to Workspace Home, press **⌘⇧H** on Mac or **Ctrl+Shift+H** on Windows and Linux. Use **Alt+Shift+H** if your browser reserves the shortcut.

### Pause a task

Where a turn offers **Pause**, it stops between steps. Choose **Continue** when you are ready. **Stop** ends the run.

### Continue an incomplete task

When a turn can go on from verified work, **Continue** appears on it. Check the saved files and receipts first. Opening a chat never sends a request by itself.

## Files, privacy and usage

Attach a UTF-8 TXT, Markdown, CSV or JSON file to a message with **Attach files**, up to 16 KiB each and 32 KiB combined. There is no model call until you send. The files of your chats are also listed in **Storage**.

Use **More actions → Preview file** to view a PDF, media, text or data privately. Opening the viewer leaves the file out of chat history and makes no model request. Results from Luma still appear in the conversation.

The model can receive your recent conversation, machine identifiers, file names, tool descriptions and excerpts of tool results, including note text, file content and device receipts. Keep secrets out of prompts and connected sources. Detection of sensitive values is incomplete and cannot undo what a model has already received.

Download important files before you delete a chat. Downloads, changes on devices, provider records and usage totals have separate lifetimes.

## Check run settings

Open a turn in the chat to see its model calls, model, effort, permissions, receipts and usage. **Settings → Luma intelligence** holds the defaults. A chat can have its own model.

## Compare days in Usage

Open **Usage** on the coordinator or in a linked browser. Under **Daily activity**, choose **7 days** or **30 days**, then **Tokens**, **Calls** or **Cost**. Tap or drag across the bars, use the previous and next buttons, or focus the graph and use the arrow keys. Home and End select the first and last visible day.

The coordinator uses UTC so the same account shows the same days in different time zones. A request counts when it starts. Each model call contributes tokens and cost on the day it finishes. A chat can cross midnight. The daily totals include provider checks. A failed call may still have usage.

A zero means a tracked day has no recorded usage. **~** marks an estimate.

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

In **Usage → Recent sessions**, search for a word from a title or a model name. Open a row to see its breakdown, and **Open chat** to return to the conversation. Opening it sends nothing.

## Read the usage for one run

Each turn in a chat shows its own usage with its steps. **Usage** shows totals, recent sessions and provider limits where a provider reports them. Reported counts take precedence over estimates, and your provider’s bill can differ.

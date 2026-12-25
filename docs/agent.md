# Work with Agent

Keep the coordinator awake and online. You can close the browser while work continues. To let another AI app or command-line agent use parts of your Luma, see [connect another program](connector.md), including what each grant allows.

[Set up a model](#choose-the-model-and-tools) · [Connect tools](#skills-and-connectors) · [Control a device](#work-across-machines) · [Schedule work](#schedule-agent-tasks) · [Check usage](#read-the-usage-for-one-run)

## Try a small task

1. Start a chat and check the machine.
2. Ask `Calculate (45 + 22) × 8 and save the result to total.txt`.
3. Open the file in the reply. Check that it contains **536**.

## Answer a live question

If Luma needs a detail, it asks in its answer. Reply in the chat. A workflow’s **Human** step, and a choice between items, show a request card instead: answer it or decline. Keep passwords, sign-in codes, keys and private material out of your answer. The model receives what you type, and replies and saved files can repeat it.

When a program on a machine ends with its report, the newest turn offers **I’ve done this · Continue**. Finish what the report asks of you first. The button sends a new message with the same machine and choices. It approves nothing.

The **Waiting** filter in **Chats** lists the chats that wait for you. During a voice call, the microphone pauses while you review an approval on screen. Use **End call** to hang up.

## Approve actions

A request card shows the action, the machine and what will be sent. Choose **Approve** or **Decline**. Some cards in your own chat also offer **Approve for this chat**. On a note that Luma drafted, it lets later notes drafted there be saved without a new card. On a device action that an API or local model asks for, it covers that one action on that computer. For opening or browsing a link, it covers only the site that the button names, so another site asks again. A later press replaces the earlier one. It ends when you press Stop in that chat, delete the chat, move to another computer or restore a backup.

A device action that matches your own request on your own machine can run without a card. A program that you set to [automatic or full access](ai.md#permissions-and-limits) also runs the simple device actions without one. A model that asks for a wider permission mode than yours, for a task or for a workflow step, always shows a card with that mode. So does a step that a model saves with no mode where it would then run wider than the turn that wrote it, unless that turn already runs in full access that you confirmed.

Luma keeps, for each step of a saved workflow, who wrote it last (you, a model or a connected program) and whether full access was allowed for it. It was allowed where you wrote the step, where it was saved in a turn in your confirmed full access, or where you approved a card that says full. A model’s step without it takes your mode, but one mode below full, and a connected program’s step takes none of your modes. A step that names full without it asks when the workflow starts, and your approval allows it. Schedules and goals that run the workflow follow the same. A link that stands in your own request can open without a card, and so can one that a program in automatic or full access opens. Other links, acting in a browser or an app, and requests from a connected program need your approval unless a [standing grant](connector.md#standing-grants) covers them.

## Work in a live tab

To let Luma work in a browser page, choose **More → Use browsers** in a chat, open one with **Open a page for Luma**, then ask about it in the chat. The page runs without a window on the coordinator, which needs Chrome, Edge, Chromium or, on a Mac, Comet installed. Luma uses your default browser if it is one of these, with an empty profile of its own, so your sign-ins stay out. You can also attach a tab of your own browser with [Beam](control.md#work-in-a-browser-tab-with-luma-beam).

In your own chat Luma reads the page without asking. Each click or typing step shows a request for your approval, also in full access. A connected program needs approval to read too. A page stays open until you close it in the browsers dialog or Luma stops.

While Luma clicks or types in a page that it opened, the step in the chat can be watched. **Take over** pauses Luma and gives you the page. **Hand back** lets it continue, and it can read what the page then shows. **Private step** hides the picture until you hand back. **Stop** ends the run. Handle passwords, sign-in codes and payments yourself. Closing a tab cannot undo what a site already did.

## Read a public page

Try `Read https://example.com/ and summarize the page.` Luma reads one public HTTPS page at a time. In your own chat no card is needed. A request card appears for a connected program, or when the model made up an address after outside text came into the turn. Addresses with a query string are not read. Scripts, forms and signed-in pages are outside its scope.

## Write without a chat

Use [Notes](notes.md) to record a conversation with permission and review AI suggestions.

## Check a machine directly

Ask to check your machines, or to create an empty tmux session on one that supports it. Use **Advanced** for a fresh session list and [terminal access](install.md#attach-to-an-existing-tmux-session). That view uses no model tokens.

## Skills and connectors

In **Settings → Luma intelligence**, check the provider next to each name in the list of skills and connectors. A scan can find supported skill folders, plug-ins and MCP settings installed for your user account. Review the label and switch on only what you want to share with your model. An installation alone does not prove sign-in or access.

- Under **New skill**, enter a **Skill name** and **Instructions**, then **Save skill**. For example, add a Weekly brief skill and ask Luma to use it on a report. You can edit or remove your own skills. At most 24 entries of the list are on at once. Never store secrets in a skill.
- **Via another AI** identifies the assistant that owns the skill or connection. For a skill that is not your own, Luma can write the request as a text with **Copy**. Paste it into that assistant, then send its non-sensitive answer back as a message. Luma has not checked that answer. This route does not import the other assistant’s account or send the request automatically.
- **MCP servers** tools use a server that the owner added on the coordinator. Tick the tools to allow.
For names shared by multiple providers, specify the provider in the request. Owner routes are separate from scheduled work and shared machines. Disabling a route in Luma does not uninstall anything from the other AI.

## Choose the model and tools

Open **Settings → Luma intelligence**. **Planner** and **Machine agents** choose the models for thinking and for machine tasks, and **Models by feature** can override them for Chat, Notes, Goals, Schedules and Desktop. **For each machine** sets a choice for one computer. [See how providers work](ai.md#models-by-feature). Keys and server addresses are added on the coordinator.

### Follow a long-running task

The chat shows the steps of a turn, what each one did and its receipts. You can leave and come back. Type another message while a turn runs and choose **Queue** to send it afterwards, or send it as steering to change the unfinished work. **Stop** cancels work that has not started. An action already running can still finish, and completed changes are not undone.

If a provider says it is busy and asks for a wait of up to 120 seconds, Luma waits and tries again up to two times. The provider may charge for each attempt.

If a connection drops or a result is unknown, check the destination before you ask again.

### How a run finishes

The model chooses among the tools that are available for this task and machine. A missing permission, an unavailable service or a lack of progress can end a run early. Check the receipts and saved files. They show what was done, not whether the work meets your goal.

**Paid providers can keep charging while the browser is closed.** Use **Stop** to cancel pending work and check Usage.

### Follow work while away

Both options are off by default and work independently.

- In the **Luma** menu on the Mac, turn on **Keep Mac awake during Agent work**. This can use extra power. It does not wake a sleeping Mac for a future schedule.
- In **Workspace settings** in the portal, turn on **Agent task alerts** and give the browser permission. Keep the tab open. Notifications omit chat titles, machine names and task details.

A dot on the portal’s account menu means a newer web workspace is ready. Choose **Open latest workspace** to start it in a new tab. Unsent drafts stay in the old tab.

## Workflows and goals

In **Workflows → New workflow**, connect **Human → Luma intelligence → Machine → Phase → Result**. Drag the nodes to arrange them. Select a node or arrow to edit it. Follow one continuous path. Add a phase or an instructed shape after each machine. Arrows set the order, even if you rearrange the drawing. An arrow’s label and instructions travel together to the next step. The last arrow into a blank Result describes what the previous step should return.

You can also ask Luma in a chat to create a workflow. Try “Create a workflow that drafts an outline on my Mac, asks me who the audience is, then rewrites it for that audience.” Open the draft from its card, check it and **Save** it on the workflow page.

Every node and connector has an **Instructions** field. A text box or shape starts as a visual annotation. Add instructions and choose **Insert on arrow** to make it a step. Its label stays on the drawing. Lines and connections to visual annotations remain for readers only.

In a step’s settings, **Add reference** gives that step a note or another item. Each run reads it as the person who started the run. If it is gone or not allowed, the run is blocked and names the step. A Luma or Result step with references needs instructions too.

Choose a starting node and point at the destination to preview an arrow. Drag an endpoint to reconnect it or the middle handle to bend it. Resize shapes with the corner handle. Zoom in for detail or fit the whole workflow to the canvas. Backspace or Delete removes a selected item. While editing a label, those keys edit its text. Escape or a click outside the editor keeps a temporary draft in this workspace. Cancel discards it.

- Leave the first Human blank to start immediately after review. Add a question there or later to pause for an answer in chat. The workspace banner takes you back to pending requests.
- Give Luma instructions to run a step on the coordinator. A blank Luma node routes work without an extra model call. A blank Result returns the final reply.
- Machine instructions and AI defaults apply to its phases and instructed shapes until the next Machine, Luma or Result. Use **AI settings** on a step for the provider, model, effort and permissions available on that computer, then **Apply**. A step override applies once. If a step has no AI and its computer has no saved choice, Luma does not start the workflow and names the step.
- Add an **Input for this run** beside **Run** if the steps need one. Choose **Run**, review the route and the request card. If a computer disconnects before a step is sent, reconnect it and approve again. A stopped or failed step ends the run.

A drawn workflow has **PNG** and **JSON** buttons in the editor. They export the drawing as it stands, saved or not: a picture, or its definition for another person or tool to read. Read `route` for the path and `steps` for the ordered tasks, handoffs and human questions. Check the contents before you share them.

In **Goals → New goal**, say what should be reached and what shows that it is reached. You can set a budget, the **Machine**, references and a workflow. **Save** it, then **Start**. Luma records each attempt and its evidence. When it is ready, check the evidence and **Accept** it, or **Stop** or **Cancel this goal**. Open a goal to pick a provider and model for it alone under **Provider**. Use **Schedules** to start later. Each attempt has **Open chat**.

## Use references

Choose **Add reference** next to the message box, or in the form of a goal or schedule, or type `@` at the start of a word. Then search and select an item. Select its label to preview it, and remove it before you send or save. Pasting a name cannot fetch private data. The provider receives what you referenced. A message, goal or schedule holds up to 16 references.

## Schedule Agent tasks

On the coordinator or in the linked owner workspace, choose **Schedules → New schedule**. Give it a name, choose what it starts, and either write **What Luma is asked** or pick a saved workflow. For a request, choose the **Machine** and add references if you like. Set **Repeats** (once, every few minutes, every day, every weekday or every week), the first run and the time zone, and what happens when a run was missed. **Show the next runs** previews the times. **Save** it, then **Activate** it.

A schedule offers **Pause**, **Run now**, **Edit** and **Delete**, and a single upcoming run can be skipped. A simple schedule that runs one command, as brought over from before, can have its name, time and repeat edited. Its command stays, and it has no **Run now**. An edited schedule stays paused until you activate it again. Deleting a schedule leaves work that already started alone. A change to what a schedule may use can put it on hold. Keep the coordinator awake and online. Each run can incur provider charges. Each earlier run has **Open chat**.

You can also ask Luma in a chat to draft a schedule. The link to **Schedules** that it offers opens the form filled in. Set the time and repeat yourself. Nothing is saved before **Save**.

## What Luma learns

After a chat has rested, Luma may learn one thing from it: see [Universes](universe.md). It never becomes an instruction. What you ask again and again may be proposed as a workflow draft, which runs only once you save and start it.

## Lines between things

What Luma found can bring what it has a [line](universe.md#lines) to.

## Workflows that Luma starts by itself

A message of the owner can come with up to three saved workflows that fit it. An AI that takes one calls `automations_run` with its ID; Luma fills the input with the person's message and runs it. In a chat with a connected program, the program is told to end, and Luma starts the workflow once it has ended.

## What Luma knows without being asked

With each request of yours, Luma first sends a short part about itself: what its pages are, the time, your computers and which are on, how many notes, goals, schedules, workflows and entries you have, and whether your Universe is open. It holds no titles, keys or addresses. Then it looks through your notes, goals, schedules and Universe entries for your words and sends what fits. [What goes along](universe.md#what-goes-along-with-a-request) says what and when. The AI can look further with the tools below.

## What the tools can do

| Group | What Agent can use |
| --- | --- |
| Your content | Search and read your notes, chats, workflows and Universes, list your goals and schedules, and draft notes and workflows. |
| Files of a chat | List, read, search, save, edit and verify text files of that chat. There is no general file browser or terminal. |
| Analysis | Calculate, and query or save a CSV or flat JSON table. A query can group by one column and count, sum or take the mean, minimum or maximum. |
| Machines | See your machines, apps, Shortcuts and providers, and ask for actions such as opening an app or link, a timer, the volume, a window, the clipboard, a reminder or a Shortcut. |
| Web and screen | Read a public page, work in an open browser or Beam tab, replay a Beam workflow, and read or use controls of the app in front. |
| Added by you | Your Luma skills and the local MCP tools that you approved. |

A connected program has only what you grant it. See [what each grant allows](connector.md#what-each-grant-allows).

### Add a local connector

In **Settings → Luma intelligence → MCP servers**, add a Model Context Protocol server that you already run and trust. Enter a **Server name** and its address, such as `http://127.0.0.1:8200/mcp`, tick **I trust this server** and choose **Add server**. Luma accepts only addresses of this computer with a port from 1024 to 65535. It does not start the server, import another app’s credentials or follow redirects. Only the app on the coordinator adds or removes a server.

Choose **Choose tools** and tick the ones you want, in the app or the owner portal. Adding a server alone grants no tool. Luma accepts only tools marked read-only with supported flat input fields. **The server itself must honor that declaration.** It receives the arguments sent to it and can use its own connections and access rights.

You can add up to six servers. A tool that changed shows unticked until you tick it again. **Remove** the server to revoke its tools.

## Review progress and device actions

**Settings → History** ([portal History](https://luma.kaikoh.io/workspace/history)) shows requests, approvals and results. **Chats** shows the conversations that are running or waiting.

- An action on a shared machine needs that owner’s grant and review.
- An unapproved card waits up to 24 hours. A device card waits up to 15 minutes.

### Work across machines

Try `On Studio, open Calendar then on Desk PC, set a 5 minute timer` with names that match your devices. Choose a machine next to the message box or name it in the request. Each step goes to the machine that it names, over that machine’s authorized connection. A [saved destination](control.md) holds in chat too: a request for another machine is refused and names the saved one. When a machine is close to its limit, Luma asks which to use. Check each proposal before you approve it.

In the Luma popup, **Open full chat** opens the chat on the main page. Press **Esc** in the main chat to stop the current task. If a dialog, menu or the popup is open, Escape dismisses it first. To go to Workspace Home, press **⌘⇧H** on Mac or **Ctrl+Shift+H** on Windows and Linux. Use **Alt+Shift+H** if your browser reserves the shortcut.

### Pause a task

A running turn has **Pause** beside **Stop**. A paused turn shows **Continue**. **Stop** ends the run.

### Continue an incomplete task

When a turn can go on from verified work, **Continue** appears on it. Check the saved files and receipts first. Opening a chat never sends a request by itself.

## Files, privacy and usage

Attach a UTF-8 TXT, Markdown, CSV or JSON file to a message with **Attach files**, up to 16 KiB each and 32 KiB combined. There is no model call until you send. The files of your chats are also listed in **Storage**.

The name of a saved file can include spaces. Saving never overwrites a file of the same name, and a refused edit leaves the file as it was. Luma checks a `.json` or `.csv` file that a turn saves: JSON has to be one complete value, and CSV needs closed quotes and rows of one width. A file that fails is not saved, the version before stays, and the model is told why so it can repair it. A file that you attach is not checked.

**Preview file** in the message box shows a file of this device without sending or keeping it. **Draw a diagram** puts a diagram into your message. A file in a reply opens in a viewer with **Download** and, for text, **Copy**. In a chat, **Ask Luma** there puts the file’s name into the message box and sends nothing.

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

In **Usage → Recent sessions**, search by words from a chat’s title, the title of the chat that handed it the work, the category (such as `Provider check`), a machine name, a provider or a model. Every word has to match, and a session that used more than one model is found by any of them. Open a row to see its breakdown, and **Open chat** to return to the conversation. Opening it sends nothing.

## Read the usage for one run

Each turn in a chat shows its own usage with its steps. **Usage** shows totals, recent sessions and provider limits where a provider reports them. Reported counts take precedence over estimates, and your provider’s bill can differ.

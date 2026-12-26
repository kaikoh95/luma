# AI and background chats

Start a **New chat** in the app or owner portal. Luma can save notes, create workflows and delegate tasks to your machines. A supported [native agent](agent-cli.md#native-agents-on-mac) can work on local projects using its existing tools and permissions.

Luma uses your own AI account, API connection or local model. You don’t need a Luma subscription, and Luma doesn’t charge for AI usage. Your provider’s rates and limits apply to both conversations and delegated tasks.

**Machine** in the message box selects the destination. By default, Luma uses the models set up on your coordinator. To use a provider installed on a paired machine, enable hosting there, then choose it in **Luma intelligence** or for one chat with the model choice in the message box. Model, effort and permission options depend on the installation. A choice for one chat stays with that chat.

Select the header mascot on any page to chat in a popup. **Open full chat** opens the same conversation on the main page. In **Chats** you can search, rename, archive and delete chats, or start a **New chat**. Use **Add reference** and **Attach files** in the message box, **Dictate** to speak a message, or **Call Luma** for a voice call.

Hold **⌘** on Mac or **Ctrl** on Windows and Linux for shortcut hints. With **⌘** or **Ctrl**, **1** opens Chats, **2** Desktops, **3** Notes, **4** Goals, **5** Schedules, **6** Workflows, **7** Clipboard, **8** Universes and **9** Constellation. Usage and Advanced have no key: open them with their button. The Windows app has no page for 2, 6 or 8. Press **⌘B** or **Ctrl+B** to toggle the sidebar. Notes keeps Bold in the editor. Press **⌘⇧H** or **Ctrl+Shift+H** to return to Workspace Home. **Alt+Shift+H** also works. Press **Esc** in the main chat to stop the current task. Escape dismisses an open menu, dialog or chat popup first. In the portal, use **Alt+Shift** with a number if your browser reserves numbered shortcuts for tabs.

Use **Add reference**, **Draw a diagram** or **Preview file** in the message box. Attach UTF-8 text, Markdown, CSV or JSON files up to 16 KiB each and 32 KiB combined. Files stay in the draft until you send. The selected provider can then read them.

## When a machine needs you

The **Waiting** filter in **Chats** lists chats that wait for you, in the app and in the linked owner portal. You can leave the page and return while Luma runs on the host.

- **Approve** lets the step go ahead as shown. Check the machine and what will be sent. **Decline** refuses it.
- **I’ve done this · Continue** appears after a program on a machine ended with its report. It sends a new message so that the work goes on. Handle system prompts directly on the device. This button grants no new access.
- **Open desktop** opens the computer’s screen when the pairing allows it.
- A question card asks for a missing detail. Keep credentials and codes out of your answer.

Several notices stack under one button with their count. Dismiss one with **×**. This hides the notice, and tasks and requests stay as they are.

Check what ran before you retry a step whose result is unknown.

## Choose your AI

Open **Settings → Luma intelligence**. Pick one default under **AI provider**, then its **Model**, **Effort** and **Permission mode**. Type in **Model** to search, or enter a name the list does not have. Choosing another default shows that one's own three, and yours are kept for when you come back. **AI on your computers** lists what was found; press **Allow** or **Choose**, and **Check again** after you install software or start a model server. Discovery does not prove that a provider account can run a task.

**More → Models by feature** can set **Agent tasks**, **Chat**, **Notes**, **Goals**, **Schedules** and **[Desktop](control.md#run-an-app-task)** apart. Otherwise each follows the default. Skills, MCP servers and other AI tools are under **More** too.
A choice made in an earlier version, such as an AI for one computer or a permission mode for one feature, still counts. The page shows it as **Set earlier**, with **Reset**.
- Desktop tasks can send screenshots to the chosen model only when you allow it, and the model needs image support.

A paired machine can receive Luma actions without running a model.

## Manual AI provider

On the computer hosting the Constellation, open **Settings → Luma intelligence** and choose **Add a key**. Only the local app can change credentials, endpoints and rates. This form lists, adds and removes API connections. Which model answers, and whether Luma intelligence is on, are set in Luma intelligence itself.

| Choice | Setup |
| --- | --- |
| On this computer | A model on this computer needs no key and no entry in this form. Start it, then choose it in Luma intelligence. |
| OpenAI · GPT, Anthropic · Claude, Google · Gemini, xAI · Grok | Enter a provider API key in its password field. Select **Find models** or type an exact model ID. Use a text model that supports the requested operation. |
| Ollama · Custom server | Enter a server the coordinator can reach. A bare address uses the native API. A path ending in `/v1` uses compatible chat completions. Enter the exact model tag or discover it. |
| No model selected | Choose a model to chat. Pairing, machine status and viewing sessions in Advanced work without AI. |

**Save connection** stores the connection. Choose it in Luma intelligence, then test a conversational prompt like `Give me three names for a hiking group`. Discovery only checks the model list. A server can list a model that cannot run chat, accept a structured response or serve your account. A failed request does not automatically switch to another paid service.

### Permissions and limits

Where you have chosen no permission mode, a run that you start from your own device (this computer, or a phone, browser or computer that you paired as your own) takes the program’s full access, if the program offers it, and so do your schedules, goals and workflows. Settings then shows **Full access**. Any choice you made stays, **Program’s own setting** included. A member, a guest, a standard link whose workspace is not proven yours, a connected program and text that somebody else drafted get the program’s own setting. So does a program that does not offer the mode, or whose managed or own settings forbid it. A step that Luma wrote into a workflow takes your mode when you start or saved it. A browser link that is not proven yours never gets full access: what it starts, and the steps of a workflow that it saved or changed, run in the program’s own mode. A workflow that was saved before this version counts as yours, except while such an old link is still paired: then it runs in the program’s own mode and says so, until you remove the link or pair it again, or save the workflow once. A workflow that was changed by a link that is gone by now counts as yours. Luma only lists modes that it can apply. The machine’s operating system and managed policies still apply. **Luma intelligence is on** turns all model use on or off.

The **Permission mode** under **AI provider** holds for every chat with that program, also after you change the AI and change back. A chat or a feature can set its own, and **Program’s own setting** leaves it to the program, which then asks as it is set up to.

- **Automatic, asks rarely** lets the program review its own steps. It may still ask when it is unsure.
- **Full access** lets the program run any command as you and change any file without asking.

**Paired means full.** In a run of your own that is in full access, chosen or by default, Luma asks nothing: not for a command, an app, a task, a workflow, a note or another ordinary change, also after it read text from outside. A chat answered by an API or a local model has no mode and counts the same way. A card stays for unpairing or removing a device or member, giving somebody access and deleting for good what cannot be undone, and where a result was kept to certain computers. A Shortcut can send messages or pay, and Luma cannot see inside it. It runs without a card too. A workflow that Luma drafts is still shown to you before it is saved.

In **Automatic**, a program in a chat gets no card from Luma to start a timer, open an app or a link, set the volume, place a window, search Maps, copy to the clipboard, add a reminder or a device note, ask the phone’s own AI or read the app in front. Shortcuts and new terminal (tmux) sessions still ask, as does everything else. In any mode, Luma asks for every request of a connected program or another person. There, **Approve for this chat** on a card allows that one action on that computer for the rest of the chat. For opening or browsing a link it allows only the site that the button names. Shortcuts and terminal sessions have no such button, a later press replaces the earlier one, and **Stop** ends it. Where a computer’s rules forbid full access only when the program starts, the run goes on in the program’s own mode and says so above the answer. A chat in one of the two modes says so under the message box. A change counts from the next message. A site that you approved can lead on to another.

Keep the coordinator awake and connected. Provider costs can accrue while the browser is closed. See [how a run finishes](agent.md#how-a-run-finishes), [live progress](agent.md#follow-a-long-running-task) and [usage limits](agent-cli.md#usage-and-limits).

### Connect an Ollama endpoint

- `http://127.0.0.1:11434` connects to the computer hosting the coordinator. Use **On this computer** for a local-only catalog and zero external API fees.
- `http://192.168.1.50:11434/api` illustrates an existing private server. HTTP sends unencrypted prompts. Use it only on a network you trust.
- `https://models.example.org/team/ollama/api/chat` and `https://models.example.org/team/v1/chat/completions` illustrate two proxy layouts. Luma preserves the prefix. The server must answer directly without redirecting.
- Put any API key in the separate key field. Luma requires HTTPS for keys outside loopback. Changing the address requires a fresh key or forgetting the old connection. Avoid credentials in addresses, model names, chat or installation prompts.

### Privacy and costs

Choosing an external service requires confirmation. This includes a custom Ollama server. The owner account’s paired clients, web workspace, writing tasks and AI-assisted plans can use that service. The service can receive your instructions, recent messages, draft text, matching app names and the available command formats. This can include content you paste from a clipboard. Screen images and the clipboard library are never automatically attached to model requests. Choose **On this computer** for sensitive work. Other members use the local fallback.

Luma encrypts saved API keys on the coordinator. The Mac package keeps the wrapping key in Keychain. Portable installations store it in the private coordinator profile. Protect that profile and its backups. A person who can read the entire portable profile could recover the keys. **Forget provider** removes the saved connection. Revoke the key with its provider to invalidate it elsewhere.

On Windows, Linux and an unsigned Mac build, a paired machine keeps the credential for its link in a file that other programs running as you can read.

**Usage** shows totals, provider limits where a provider reports them, and recent sessions. Search sessions by title, parent chat, category or model, and **Open chat** to return to a conversation that is still here.

Older activity can appear as **Earlier usage**. A disconnected machine may be unable to report its final calls. Reported token counts take precedence. A tilde marks an estimate. To estimate external costs, enter input and output prices in USD per million tokens under the pricing fields of a connection. Cached input and cache writes default to the input price. Prices apply to future calls. Unpriced calls are marked separately. Luma cannot determine your final provider invoice. Local inference has no API fee.

## Work across machines in one conversation

1. Choose a machine next to the message box or name an authorized one. Try `On my Mac, open Calendar then on my laptop, set a 5 minute timer`. Substitute your devices.
2. Check each destination and approve requests in chat. Use **Schedules** to run a task later.
3. While a turn runs, type a message and choose **Queue** to send it afterwards, or send it as steering to change unfinished work. Use **New chat** for an independent request.
4. **Stop** cancels generation and withdraws pending work. An action already running on a machine can still finish. Pause a recurring schedule separately to prevent future runs.

The coordinator keeps the conversation alive when a tab closes. Keep it awake with Luma running. The receiving device must be reachable and able to run the action. On a phone, open the web workspace and choose a paired desktop as the destination.

When a turn can go on from verified work, choose [**Continue**](agent.md#continue-an-incomplete-task) on it. Check receipts first if a machine’s result is uncertain.

The files of your chats are listed in **Storage**. A [native agent](agent-cli.md#native-agents-on-mac) may also use files and tools outside them. Another person needs the machine ticked for them. See the [control guide](control.md) for screen sharing.

A person you [invite](sharing.md#invite-someone) has their own chats, notes and goals. Their chats can use the AI on the machines you ticked for them, and no other. **That AI runs as your user on the machine and can read files on it**, including projects, documents, SSH keys, browser data and the history and tools of your AI programs. On the main computer it can also reach Luma’s database and keys, even where your notes are **Off** for that person. [What they can reach](sharing.md#what-they-can-reach)

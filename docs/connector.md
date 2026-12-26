# Connect another program to Luma

[Add](#add-luma-to-a-program) · [Ticks](#connect-with-your-own-ticks) · [Grants](#what-each-grant-allows) · [Presses](#presses) · [Standing grants](#standing-grants) · [Stop or change](#pause-change-or-disconnect) · [Proof gates](#per-system-proof-gates)

An AI app or command-line agent such as Claude Code, Codex or Gemini CLI can use parts of your Luma. You choose what it may do. This is the other direction from [models and clients that Luma uses](agent-cli.md). Luma 1.0.0 offers no hosted connector: the program runs on your main computer or on another computer of yours.

## Before you start

- A program on your main computer needs no account, no internet and no portal. You connect it in the Mac app with one press.
- To connect from your portal, or a program on another computer, sign in to your [portal account](portal-accounts.md) on the main computer. Signing out suspends the connections made while signed in, until you sign in again with the same account or resume a program of the main computer in the app. Signing in with a different account ends them.
- Keep Luma running. The program reaches it through a small launcher that comes with Luma.
- On another computer of yours, pair the desktop app first. It must be your own computer and not shared with another account.
- The door for programs on a Windows computer stays closed until its [proof gate](#per-system-proof-gates) holds.

## Add Luma to a program

On your Mac, this is all of it:

1. Open the machine in **Constellation**, find **Connected agents** and open **Add Luma to…**. Copy the line for Claude Code, Codex, Gemini CLI or another program.
2. Add it to the program and start the program.
3. Luma comes to the front and asks **Allow Claude Code to use Luma?** Press **Allow** and confirm on the Mac, once. Where the Luma window is closed, macOS shows a notice: press it.

The program's first call waits for your answer. A program that does not wait hears that Luma is asking, and you ask it again after you allow it.

**Allow** means all that you can do in Luma, on all your computers, with what comes later too: no card for each call and no standing grant. What still asks you is an AI that Luma has not used before, and the questions of the AI program that runs for a request. The program stays one of its own: its name stands at everything it does, and **Pause**, **Disconnect** and **Stop** work as for any other.

**Choose…** lets you tick what it may do instead. **No** is remembered: the program is not asked about again, and stands in Connected agents as **Not allowed**, with **Allow**. A connection that you ticked has **Allow everything**.

## Connect with your own ticks

Use this for a program on another computer of yours, or to choose what a program may do before you add it.

1. Open the machine in **Constellation** and find **Connected agents**, in the app or in your portal. Choose **Connect an agent**.
2. Choose the machine and give the program a short label. Use lowercase letters, digits and hyphens, up to 32. A label that looks like one already in use is refused.
3. Tick what it may do, and name the machines, providers, workflows or Universes where asked. Nothing is ticked for you.
4. Confirm. For a program on your main computer, confirm on the computer in the app: that is all. For a program on another computer, confirm on the computer and then approve in your browser. From the portal, approve in your browser. The approval page shows a code that matches the one in Luma and asks for a sign-in from the last five minutes. On Windows and Linux, connect from the portal.
5. Luma says **Connected**. Open **Line to copy** and add it to the program. There are forms for Claude Code, Codex, Gemini CLI and others. The line holds a program, a file and `--as <label>`. It holds no password or key.

For another of your computers, the line that Luma shows on that computer ends in `--as <label>.<tag>`. Luma there carries the calls to your main computer, directly or through the portal.

**Every program of the same user on that computer can use the same label and get the same access.** What the program reads goes to its own AI provider. A program with its own network access can send it elsewhere.

On a self-hosted portal that uses direct Google sign-in, approving while you are already signed in asks you to sign out, sign in again and then open the link from Luma once more. This is a known limit.

## What each grant allows

A connection can always ask for its own status, check a run and stop it. Everything else needs a grant, or your **Allow** of all.

Unpairing only takes access away: with **Allow** of all it goes without a card. No tool makes a pairing code, gives full control, undoes a stop or changes a role.

| Grant | What the program can do | Tools |
| --- | --- | --- |
| Ask Luma | Send a request to Luma, steer, pause and continue its own runs, work with the chats it started and their files, calculate and query data | `luma_ask`, `luma_steer`, `luma_pause`, `luma_continue`, `chats_*`, `files_*`, `math_calculate`, `data_query` |
| See machines | Look at the machines you name, their apps and Shortcuts, and list your paired browsers, phones and computers | `machines_inspect`, `apps_search`, `shortcuts_list`, `devices_list` |
| Device actions | Propose a supported action on the machines you name, or unpair devices | `devices_run`, `devices_unpair` |
| Tasks | Run a task with the providers you name | `tasks_run` |
| Read notes | Read notes and diagrams | `notes_search`, `notes_read`, `diagrams_query` |
| Draft notes | Write drafts. Your notes stay as they are | `notes_draft` |
| Save notes | Save a note | `notes_save` |
| Read media | Read pictures, audio and video | `media_read` |
| Read web pages | Read a web address | `web_read` |
| Read your chats | Read chats of your own | `chats_list`, `chats_read` |
| Automations | Read the workflows you name, draft and check new ones, or run the named ones | `automations_*` |
| Universes | Search and read the Universes you name | `universe_search`, `universe_read` |

What you grant holds in every [Universe](universe.md). Notes, chats and media that a program may read are those of all of them, also of ones you make later. A grant for named Universes covers those you named. A program cannot choose a Universe for what it starts. Where Luma itself uses a program such as Claude Code or Codex to answer you, it stays in the Universe of that run.

**Running tasks is the same as a shell as your user**, including Luma's own data folder. Give it only to a program you would let type commands.

A grant for a workflow covers the workflow as it is now. A later edit needs a new yes. An update of Luma can bring new actions under a grant you already gave. They stay off until you tick them in **Change access**.

## Presses

Some calls wait for you, one by one: asking Luma, device actions, tasks, saving a note, reading a web address and running a workflow. The card shows in the Luma app or the portal, and you answer it there. A program cannot answer its own card, and a paired phone cannot answer it. After three declines the connection pauses.

## Standing grants

A standing grant lets one kind of call go without a card. It is off until you give it. Press **Always allow** on a request to allow exactly what its card shows, or add one under **Without a press** on the connection. Each is given one at a time, confirmed like the connection itself: for a program on your main computer, one press in the app. **Take back** removes it at once.

Where the `press-needs-presence` check does not hold for your system, the page says so beside them. You can still give one.

| Grant | What it covers |
| --- | --- |
| Asking a provider | One provider on one machine, given with **Always allow** on a request |
| Machine task | Tasks with one provider on one machine in one mode, given with **Always allow** on a request |
| Workflow or goal | One workflow or goal as it stands. An edit ends it. Never one that this program drafted |
| Device actions | Timer, volume, window or opening named apps, on one machine, until a date at most a year away |
| Saving notes | New notes that the program wrote, until you edit or publish one |
| One web host | Reading addresses on one host. Not for a connection that can also read your private content, act in your browser or run tasks |

A standing grant never applies to scheduled or delegated work. After a move or a restore you confirm the connection again, and the lines name each standing grant.

## Pause, change or disconnect

**Pause**, **Turn Connections off**, **Disconnect** and removing access act at once and need no confirmation. Adding access needs the confirmations again. **Turn Connections off** stops every program. Luma announces new or changed access for a day, with **Disconnect** and **Keep**.

A connection pauses by itself after 90 days without use. You can also choose **Stop without the portal**, so that a connection pauses when your computer has had no contact with the portal for 15 minutes, 1 hour or 24 hours. It is off at first.

While your computer is off, sign in to the portal and disconnect a program from your computers list. The computer obeys that before it answers the program again. After restoring a backup, each connection waits until you resume it.

## Per-system proof gates

Some protections depend on the operating system. Luma names each as a gate and says what it cannot prove, on the cards of a connection.

- `press-needs-presence`: a press needs you. Until it holds, Luma says so beside the standing grants.
- `peer-observed`: a call from inside a run is told apart from other programs.
- `local-bearer-not-readable`: other programs of your user cannot read the dashboard's key.
- `socket-private`: other users of the computer cannot reach the door.
- `windows-pipe`: the door on Windows.

The claim of each gate, and the sentence shown until it holds, are in [hub/connector-gates.js](../hub/connector-gates.js). The record of results for each system is in [hub/connector-gate-results.js](../hub/connector-gate-results.js).

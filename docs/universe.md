# Universes

A Universe is a workspace. It has its own chats, notes, goals, schedules and workflows, its own entries, and what Luma learned from your work there. Make one for each kind of work or purpose, such as work and home.

Your AI accounts and settings are the same in every Universe, and so are Constellation, Clipboard, Storage and Usage. So are your machines, unless you [leave one out](#machines).

You start with one, called **Personal** unless you gave it a name. Everything you had before is in it.

## Choose a Universe

The name of the Universe stands under the Luma circle at the top of the page, also when you have only one. Press it for the quick switcher. Search by name, or move with the arrow keys and press Enter. Escape closes it. Each row says what runs there, what waits for you and what has finished. A press on a row chooses that Universe. Where it has something running, waiting or finished, the press also opens that chat.

- **New Universe** is in the switcher, and **Create Universe** is on the Universes page. The name is filled in with **My Second Workspace**, then **My Third Workspace**, then **Workspace 4** and so on. Type over it if you like.
- **Colour.** Pick one when you make a Universe. It colours the glow of the circle and the map.
- **Rename** a Universe with **Universe name** in its **Settings** on the Universes page. When you make your second one, you can also rename the first there and then.
- **Default.** Tick **Default Universe** in its settings. A window where you have not chosen yet starts there. After that, it starts with the Universe you chose last in that browser or app.

The lists of chats, notes, goals, schedules and workflows show the chosen Universe, and new things go into it. A chat that waits for you in another Universe stands in the list of chats too. When you open something from another Universe, the label names that one. While Luma works on a chat, the label also says what it used, such as **Work · 3 notes**. Members have no Universes of their own. [What they can read of yours](sharing.md#what-they-can-reach)

The chat built into the iPhone, Android and Windows apps has no switcher. What you start there goes into your first Universe.

## What stays apart

A message is answered in the Universe of its chat. A goal, a schedule and a workflow run in their own Universe. A schedule that runs a workflow of another Universe runs it in the workflow's. The same holds for a step on another machine.

In a run, Luma and the AI that answers find, open and change only:

- what is in that Universe,
- entries with **Use everywhere** ticked, and
- what you name with `@`. That brings the thing you named, not what is linked to it.

**Use everywhere** is a box in the entry editor. It is off unless you tick it. An entry kept to one machine stays on that machine. A standing instruction is an entry, so it applies in its own Universe only, unless you tick the box. When you make your second Universe, Luma asks which of your standing instructions to use in every Universe.

When you type `@`, what is in this Universe comes first, then the rest with the name of its Universe.

[Programs you connected](connector.md) keep the access you gave them, in every Universe.

## Machines

A Universe can use all your machines, also ones you add later. To keep one off, open **Leave out a machine** when you make the Universe, or untick it under **Machines** in its settings. Add it back at any time, there or with **Add node** on the map. Luma asks first where that lets an entry be used on more machines.

In your first Universe, leaving a machine out keeps its entries off that machine. In any other Universe it covers everything in it, and a run there cannot act on that machine.

## Move, copy and delete

- **Move to…** in the menu of a chat, note, goal, schedule or workflow puts it in another Universe. For a workflow, Luma names the goals and schedules that use it and offers to take them along. Something that is running or waiting cannot be moved.
- **Copy to…** makes a second one. A copied note has the same text and drawings. Its recordings and files stay with the original, and Luma says how many. A workflow is saved anew. A goal or a schedule opens as a filled-in form, switched off. A chat can only be moved.
- An entry has **Move to another Universe** and **Copy to another Universe** in its **Details**. A move keeps the entry, its original and its files. Its themes and lines stay behind.
- **Delete Universe** is in its settings. Luma says what the Universe holds before it asks you. Everything is put away with it, and its schedules and other work stop. You cannot delete it while something runs there. Your first Universe cannot be deleted.
- **Deleted Universes**, on the Universes page, lists what you deleted. **Restore** brings all of it back.

For the first message of a new chat, Luma may ask **This looks like Home. Switch?** when your words fit only one other Universe. It looks on your machine, without an AI, and never switches by itself.

## Several at once

Work runs in several Universes at the same time, also with the same AI account. One chat still takes one message at a time, and only one run can work on a machine's screen at a time. A provider may limit how much you can ask at once.

## Where it is kept

Chats, notes, goals, schedules and workflows live on the machine that runs Luma. Another device shows them while that machine is on. A browser that has opened Notes keeps a copy of your notes, so it can show them while the machine is off. For entries, see [local and linked Universes](#local-and-linked-universes).

## Entries and the map

**Universes** is above **Constellation** in the owner sidebar. Open Universes with ⌘9 or Ctrl+9 and Constellation with ⌘⇧C or Ctrl+Shift+C. The page shows the map of the chosen Universe. Choose **Add node**, then **Add entry**, to save notes, chat or workflow references, skills and originals. Add themes and link an entry to several themes. The same entry ID is shared across themes and survives renaming. Use **Add reference** or type `@` in a chat, goal or schedule, type `@` in a note, or add a reference to a step of a workflow.

**Add node** also puts a machine on the map. The card of a machine has **Add an entry for this machine** and, where nothing is joined to it, **Take off the map**.

## What goes along with a request

The entries, notes, goals and schedules of the Universe you work in count wherever you ask: a message, a goal, a schedule and each step of a workflow, whether an API or local model answers or a program such as Claude Code or Codex does. Entries with **Use everywhere** come along from other Universes too.

- **What you mention** with `@` goes along. A mention that may not go to the chosen machine stops the request.
- **Standing instructions** go along by themselves, marked as yours and apart from the request. One with scope words needs one of them in the request. If a program's run has no room for them, the run says so.
- **Your notes, goals and schedules** go along the same way, as reference material. A short note goes whole, a long one as the passages around your words, up to 4,000 bytes. A goal goes with its brief, its evidence and its state, a schedule with what it asks, how often and when next. A withheld note never goes by itself, and neither does anything that a connected program or an outside source wrote. Mention it, or ask the AI to search.
- **Titles of what nearly fits** go along, so that the AI can open one: up to 24, among them the entries of the same theme and what changed or is due on a day you name, such as yesterday or Tuesday.
- **Relevant entries** go along as reference material, never as instructions. Every entry takes part, except one with **Only when I mention it** ticked, and a lesson whose source was deleted. An entry goes along when its title, a tag or a theme stands in your words, when at least half of its title's words do and one of them is rare, or when three rare words of its text do. Other forms of a word count too (invoice, invoices), in Chinese and Japanese too. An entry with scope words needs one of them in your words. An entry with an arrow to a machine and none to Intelligence goes along on that machine alone. Entries upstream of the ones that go along follow. Where two fit about equally, the newer one goes first. Luma keeps the words it searches in memory, and drops them when the Universe locks.

Luma matches your own words: the message, the goal, the schedule's request, a step's instructions and the run's input. Step instructions that a model wrote match nothing unless full access was allowed for that step, or until you change and save it. It never matches text from outside or from another step. Mentioned entries count first, then standing instructions, then relevant ones. At most eight relevant entries go along. One is left out whole when the three together would pass 16,000 bytes.

An entry for another machine stays there. A workflow step leaves out an automatic entry that a later step's machine may not have. A standing instruction for one machine still goes to every step on it. If a chat model would hand work to a machine that such an entry may not reach, Luma says so instead. Guests, members, connected programs, words that a connected program drafted and machines that are not yours get nothing by themselves. A greeting takes your standing instructions alone. A local-only request sends nothing to a program. A step's answer goes to the later steps, also on other machines, and can repeat what the step was given. A goal that runs a workflow gives it the goal's brief, evidence and references.

Under an answer, **Went through** names what went along, with two names first and the rest behind **more**. Press a name to open it. There it also says what fitted and stayed out: too long, kept to one machine, or the Universe is locked.

## Lines

An arrow is the way Luma goes. A line says that two things belong together: a note, goal, schedule or entry that links or mentions another has a sure line to it, and one that holds another's name (two words, or one long word) has a likely one, which you can keep or remove. A removed line does not come back. With a request, what a found item has a line to goes along too, one step, behind everything that was found itself, and never a withheld entry or one you keep to mentions. Where two or more lines of an item lead into a theme it is not in, Luma suggests the theme and never moves it by itself. Only what is in the Universe of the run goes along by its lines. Lines are found on your machine; no AI is called.

## Workflows come first

Luma looks at the saved workflows of this Universe before anything else. Those that fit a message are offered to the AI that answers it, and it takes one only for a task that the workflow does. Luma then runs its steps, as if you had pressed Run, and its result is the answer. The chat shows **Using** with the steps below it; **Stop** ends it. `@` a workflow to put it first, or say "without the workflow".

Not offered: a workflow that you switched off with **Luma may use this by itself** on its page, one with words or a step from a connected program, one whose machine is offline or whose step has no AI (the line under the answer says so), and, for a schedule or a goal, one that asks you something. A step of a workflow never picks another.

## Local and linked Universes

The desktop app opens an encrypted local Universe without signing in. A linked owner workspace can use that same graph while the coordinator is online. If a linked account has its own Universe, you can choose it in the switcher too. Use **Copy to another Universe** to copy an entry and its original into the other graph. Copied entries start as reference material. A move to another coordinator and a [backup](move-coordinator.md) carry the local Universes with their key.

A linked Universe can lock, for example when its access ends. Its entries are then closed. Its chats, notes, goals, schedules and workflows stay open to you, and a run there works without the entries.

## The map

The map always shows System, Luma in the middle of the **Workflows** layer, and **Notes**, **Goals** and **Schedules**. Workflows, notes, goals and schedules on it are those of this Universe. These cannot be deleted or renamed. System's arrow leads into Luma, and arrows of the map lead from the Workflows layer to each of the three frames, to each theme with something that goes along (with many themes their ways run together) and to each loose entry, fainter (with more than twelve, one arrow to all of them). An entry you keep to mentions, and one your own line joins to Luma or System, has none; you cannot draw or remove a line at them. A press, a tap or **Enter** on anything on the map opens a small card beside it and leaves the map as it is: what it is, its count or state and, where it has a page, a link to that page. A browser opens the link in a new tab; the Mac app opens it in its window, and **Back** returns to the map. An entry's card has **Details** for its full text and what can be done with it. **Esc**, a press beside the card or its close button closes it. Each frame shows the newest or first few (6 on a narrow screen, 12 otherwise) with the whole number; **more** adds 24 at a time, up to 96. Goals and schedules stand by title, notes by pinned and last change. The card of System says how much Luma holds. You can move the frames; a drag of the layer moves Luma with it. Pinch, on a touch screen or a trackpad, zooms about the point between the fingers, out as far as the whole Universe; one finger moves the map. A phone opens with the whole in view and keeps the view you chose; **Fit** brings the whole back.

With more than twelve entries in one place, they stand in a grid of which only what is in view is in the page. Far off they are dots, and a theme shows its name and count; a press on a dot, find, or zooming in brings an entry back.

## Key and coordinator access

Create a linked Universe while signed in to a Luma account backed by Supabase and a live access policy. Save the generated recovery key outside Luma, for example in your password manager. Open Universes in a second browser and enter that key to see the account's graph. The recovery key stays in the browser during unlock. There is no recovery if every copy of the key is lost.

When you unlock Universe in a linked owner workspace, Luma automatically syncs access to the paired coordinator. The coordinator verifies the account and encrypted graph before saving access in its private credential store. You can then open Universe directly on that machine.

Universe settings show when the coordinator’s session expires. Opening an unlocked Universe in the linked workspace renews sync when needed. While the session is active, scheduled runs can access relevant knowledge without the browser open. A scheduled task that explicitly references Universe needs that access to proceed. **Pause sync** clears the coordinator’s local access and keeps it paused until you choose **Resume sync**. Portal sign-out clears browser access. Provider and account access checks can limit background runs before the displayed expiry.

## Files and suggestions

An original of up to 25 MiB is preserved byte for byte in private Storage. Download it from its entry on another authorized surface. Originals in the linked Universe remain available when the source machine is offline. The local Universe serves originals from its coordinator. An entry goes along with a request as its text and the words read from its original. The original file itself does not go along.

Luma selects a discovered small model on the selected compatible provider when one is available. A Universe follows your default AI; to give it another, open **Use another AI** in Universe settings. Supported reasoning adapters apply the effort setting. Suggestions use a bounded excerpt and reviewable tags or a theme. Only the owner can use an entry as a standing instruction.

With **Self-improvement** on, Luma can learn from your chats. It is on in every Universe, except where you switched it off. A lesson goes to the Universe of its chat. Once a chat has been quiet for ten minutes, and only where there is something new to learn (you wrote again after an answer, you stopped or steered it, or an action failed and then worked), one small model call reads your last six messages and what was proven to work, and files at most one lesson: a correction, a way that worked, or a lasting preference. It uses the model that the Universe's settings name, else your choice for thinking, at most ten calls a day for all Universes together, about 2,300 tokens each. It shows in Usage as **Learning**.

A lesson is reference material, never an instruction. It is listed as **Learned by Luma** with its date and its chat, and you can edit or delete it, or undo it. The five newest preferences go along with each request. A lesson you edited is never overwritten: Luma files a suggestion beside it, which goes along only when you mention it. Luma learns nothing from connected programs, members or guests, from local-only requests, messages with attached files, anything withheld or kept to one machine, text from outside, or anything that looks like a key or password. A lesson whose source you delete goes along only when you mention it.

**Proposed workflows.** Luma looks in each Universe by itself. Where you asked much the same three times on two days within 30 days, with no correction and no workflow that fits, or corrected a workflow twice, Luma may draft one, or a change of it. It stands on the Workflows page as **Suggested by Luma** with **Open** and **No**. It is a draft: it never runs by itself, becomes a workflow only when you save it, and ends after 7 days. At most one a day, within the same ten calls; a **No** is remembered. Nothing is proposed for a Universe with Self-improvement off.

**System** goes along with every request of yours by itself: a short guide to what Luma can do, the time, your machines and how much there is to search in this Universe. You no longer need to mention `@System`. A coordinator can supplement it with its owner-only `universe-system-guidance.txt` beside its data file. Set the file to mode `0600`. The System panel, reference catalogue, and public notes do not display the file or internal product prompts.

## Install

For self-hosting, follow [the Luma database setup](../supabase/README.md#install-on-your-own-hosted-project). The graph uses an atomic account-scoped encrypted document with a 4 MiB ciphertext limit. Postgres stores an opaque version for conflict detection. Storage names contain only the account namespace and an opaque original ID.

The graph stores titles, content, source references, themes, permissions, tracking of known paired machines, original metadata and proposals as ciphertext. The browser and enrolled coordinator decrypt and search in their trusted runtimes. Supabase can observe account IDs, opaque original IDs, sizes and database or Storage access activity.

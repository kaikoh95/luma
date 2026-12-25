# Universes

**Universes** is above **Constellation** in the owner sidebar. Open Universes with ⌘9 or Ctrl+9 and Constellation with ⌘⇧C or Ctrl+Shift+C. Use **Add entry** to save notes, chat or workflow references, skills, and originals. Add themes and link an entry to several themes. The same entry ID is shared across themes and survives renaming. Use **Add reference** or type `@` in a chat, goal or schedule, type `@` in a note, or add a reference to a step of a workflow.

## What goes along with a request

Your Universe, notes, goals and schedules count wherever you ask: a message, a goal, a schedule and each step of a workflow, whether an API or local model answers or a program such as Claude Code or Codex does.

- **What you mention** with `@` goes along. A mention that may not go to the chosen computer stops the request.
- **Standing instructions** go along by themselves, marked as yours and apart from the request. One with scope words needs one of them in the request. If a program's run has no room for them, the run says so.
- **Your notes, goals and schedules** go along the same way, as reference material. A short note goes whole, a long one as the passages around your words, up to 4,000 bytes. A goal goes with its brief, its evidence and its state, a schedule with what it asks, how often and when next. A withheld note never goes by itself, and neither does anything that a connected program or an outside source wrote. Mention it, or ask the AI to search.
- **Titles of what nearly fits** go along, so that the AI can open one: up to 24, among them the entries of the same theme and what changed or is due on a day you name, such as yesterday or Tuesday.
- **Relevant entries** go along as reference material, never as instructions. Every entry takes part, except one with **Only when I mention it** ticked, and a lesson whose source was deleted. An entry goes along when its title, a tag or a theme stands in your words, when at least half of its title's words do and one of them is rare, or when three rare words of its text do. Other forms of a word count too (invoice, invoices), in Chinese and Japanese too. An entry with scope words needs one of them in your words. An entry with an arrow to a computer and none to Intelligence goes along on that computer alone. Entries upstream of the ones that go along follow. Where two fit about equally, the newer one goes first. Luma keeps the words it searches in memory, and drops them when the Universe locks.

Luma matches your own words: the message, the goal, the schedule's request, a step's instructions and the run's input. Step instructions that a model wrote match nothing unless full access was allowed for that step, or until you change and save it. It never matches text from outside or from another step. Mentioned entries count first, then standing instructions, then relevant ones. At most eight relevant entries go along. One is left out whole when the three together would pass 16,000 bytes.

An entry for another computer stays there. A workflow step leaves out an automatic entry that a later step's computer may not have. A standing instruction for one computer still goes to every step on it. If a chat model would hand work to a computer that such an entry may not reach, Luma says so instead. Guests, members, connected programs, words that a connected program drafted and computers that are not yours get nothing by themselves. A greeting takes your standing instructions alone. A local-only request sends nothing to a program. A step's answer goes to the later steps, also on other computers, and can repeat what the step was given. A goal that runs a workflow gives it the goal's brief, evidence and references.

Under an answer, **Went through** names what went along, with two names first and the rest behind **more**. Press a name to open it. There it also says what fitted and stayed out: too long, kept to one computer, or the Universe is locked.

## Lines

An arrow is the way Luma goes. A line says that two things belong together: a note, goal, schedule or entry that links or mentions another has a sure line to it, and one that holds another's name (two words, or one long word) has a likely one, which you can keep or remove. A removed line does not come back. With a request, what a found item has a line to goes along too, one step, behind everything that was found itself, and never a withheld entry or one you keep to mentions. Where two or more lines of an item lead into a theme it is not in, Luma suggests the theme and never moves it by itself. Lines are found on your computer; no AI is called.

## Workflows come first

Luma looks at your saved workflows before anything else. Those that fit a message are offered to the AI that answers it, and it takes one only for a task that the workflow does. Luma then runs its steps, as if you had pressed Run, and its result is the answer. The chat shows **Using** with the steps below it; **Stop** ends it. `@` a workflow to put it first, or say "without the workflow".

Not offered: a workflow that you switched off with **Luma may use this by itself** on its page, one with words or a step from a connected program, one whose computer is offline or whose step has no AI (the line under the answer says so), and, for a schedule or a goal, one that asks you something. A step of a workflow never picks another.

## Local and linked Universes

**New Universe** at the top of the list creates another one. Name it, tick its machines and choose **Create Universe**.

The desktop app opens an encrypted local Universe without signing in. A linked owner workspace can use that same graph while the coordinator is online. If a linked account has its own Universe, the map shows both with separate identifiers. Use **Copy to another Universe** to copy an entry and its original into the other graph. Copied entries start as reference material. A move to another coordinator and a [backup](move-coordinator.md) carry the local Universe with its key.

The map always shows System, Luma in the middle of the **Workflows** layer, and **Notes**, **Goals** and **Schedules**. These cannot be deleted or renamed. System's arrow leads into Luma, and arrows of the map lead from the Workflows layer to each of the three frames, to each theme with something that goes along (with many themes their ways run together) and to each loose entry, fainter (with more than twelve, one arrow to all of them). An entry you keep to mentions, and one your own line joins to Luma or System, has none; you cannot draw or remove a line at them. A press, a tap or **Enter** on anything on the map opens a small card beside it and leaves the map as it is: what it is, its count or state and, where it has a page, a link to that page. A browser opens the link in a new tab; the Mac app opens it in its window, and **Back** returns to the map. An entry's card has **Details** for its full text and what can be done with it. **Esc**, a press beside the card or its close button closes it. Each frame shows the newest or first few (6 on a narrow screen, 12 otherwise) with the whole number; **more** adds 24 at a time, up to 96. Goals and schedules stand by title, notes by pinned and last change. The card of System says how much Luma holds. You can move the frames; a drag of the layer moves Luma with it. Pinch, on a touch screen or a trackpad, zooms about the point between the fingers, out as far as the whole Universe; one finger moves the map. A phone opens with the whole in view and keeps the view you chose; **Fit** brings the whole back.

With more than twelve entries in one place, they stand in a grid of which only what is in view is in the page. Far off they are dots, and a theme shows its name and count; a press on a dot, find, or zooming in brings an entry back.

## Key and coordinator access

Create a linked Universe while signed in to a Luma account backed by Supabase and a live access policy. Save the generated recovery key outside Luma, for example in your password manager. Open Universes in a second browser and enter that key to see the account's graph. The recovery key stays in the browser during unlock. There is no recovery if every copy of the key is lost.

When you unlock Universe in a linked owner workspace, Luma automatically syncs access to the paired coordinator. The coordinator verifies the account and encrypted graph before saving access in its private credential store. You can then open Universe directly on that machine.

Universe settings show when the coordinator’s session expires. Opening an unlocked Universe in the linked workspace renews sync when needed. While the session is active, scheduled runs can access relevant knowledge without the browser open. A scheduled task that explicitly references Universe needs that access to proceed. **Pause sync** clears the coordinator’s local access and keeps it paused until you choose **Resume sync**. Portal sign-out clears browser access. Provider and account access checks can limit background runs before the displayed expiry.

## Files and suggestions

An original of up to 25 MiB is preserved byte for byte in private Storage. Download it from its entry on another authorized surface. Originals in the linked Universe remain available when the source machine is offline. The local Universe serves originals from its coordinator. An entry goes along with a request as its text and the words read from its original. The original file itself does not go along.

Luma selects a discovered small model on the selected compatible provider when one is available. A Universe follows your default AI; to give it another, open **Use another AI** in Universe settings. Supported reasoning adapters apply the effort setting. Suggestions use a bounded excerpt and reviewable tags or a theme. Only the owner can use an entry as a standing instruction.

With **Self-improvement** on, Luma can learn from your chats. It is on in every Universe, except where you switched it off. Once a chat has been quiet for ten minutes, and only where there is something new to learn (you wrote again after an answer, you stopped or steered it, or an action failed and then worked), one small model call reads your last six messages and what was proven to work, and files at most one lesson: a correction, a way that worked, or a lasting preference. It uses the model that the Universe's settings name, else your choice for thinking, at most ten calls a day, about 2,300 tokens each. It shows in Usage as **Learning**.

A lesson is reference material, never an instruction. It is listed as **Learned by Luma** with its date and its chat, and you can edit or delete it, or undo it. The five newest preferences go along with each request. A lesson you edited is never overwritten: Luma files a suggestion beside it, which goes along only when you mention it. Luma learns nothing from connected programs, members or guests, from local-only requests, messages with attached files, anything withheld or kept to one computer, text from outside, or anything that looks like a key or password. A lesson whose source you delete goes along only when you mention it.

**Proposed workflows.** Where you asked much the same three times on two days within 30 days, with no correction and no workflow that fits, or corrected a workflow twice, Luma may draft one, or a change of it. It stands on the Workflows page as **Suggested by Luma** with **Open** and **No**. It is a draft: it never runs by itself, becomes a workflow only when you save it, and ends after 7 days. At most one a day, within the same ten calls; a **No** is remembered. Nothing is proposed while Self-improvement is off in any of your Universes.

**System** goes along with every request of yours by itself: a short guide to what Luma can do, the time, your computers and how much there is to search. You no longer need to mention `@System`. A coordinator can supplement it with its owner-only `universe-system-guidance.txt` beside its data file. Set the file to mode `0600`. The System panel, reference catalogue, and public notes do not display the file or internal product prompts.

## Install

For self-hosting, follow [the Luma database setup](../supabase/README.md#install-on-your-own-hosted-project). The graph uses an atomic account-scoped encrypted document with a 4 MiB ciphertext limit. Postgres stores an opaque version for conflict detection. Storage names contain only the account namespace and an opaque original ID.

The graph stores titles, content, source references, themes, permissions, tracking of known paired machines, original metadata and proposals as ciphertext. The browser and enrolled coordinator decrypt and search in their trusted runtimes. Supabase can observe account IDs, opaque original IDs, sizes and database or Storage access activity.

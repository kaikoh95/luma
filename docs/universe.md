# Universes

**Universes** is above **Constellation** in the owner sidebar. Open Universes with ⌘9 or Ctrl+9 and Constellation with ⌘⇧C or Ctrl+Shift+C. Use **Add entry** to save notes, chat or workflow references, skills, and originals. Add themes and link an entry to several themes. The same entry ID is shared across themes and survives renaming. Use **Add reference** or type `@` in a chat, goal or schedule, type `@` in a note, or add a reference to a step of a workflow.

## What goes along with a request

Your Universe counts wherever you ask: a message, a goal, a schedule and each step of a workflow, whether an API or local model answers or a program such as Claude Code or Codex does.

- **What you mention** with `@` goes along. A mention that may not go to the chosen computer stops the request.
- **Standing instructions** go along by themselves, marked as yours and apart from the request. One with scope words needs one of them in the request. If a program's run has no room for them, the run says so.
- **Relevant entries** go along as reference material, never as instructions. Your own words must name the entry's title, a tag or a theme, and one of its scope words if it has any. The entry must be set to **relevant** or be connected by an arrow to Intelligence or to the computer that does the work. Entries upstream of the ones that go along follow.

Luma matches your own words: the message, the goal, the schedule's request, a step's instructions and the run's input. Step instructions that a model wrote match nothing unless full access was allowed for that step, or until you change and save it. It never matches text from outside or from another step. Mentioned entries count first, then standing instructions, then relevant ones. A relevant entry is left out whole when the three together would pass 16,000 bytes.

An entry for another computer stays there. A workflow step leaves out an automatic entry that a later step's computer may not have. A standing instruction for one computer still goes to every step on it. If a chat model would hand work to a computer that such an entry may not reach, Luma says so instead. Guests, members, connected programs and words that a connected program drafted get nothing by themselves. A local-only request sends nothing to a program. A step's answer goes to the later steps, also on other computers, and can repeat what the step was given. A goal that runs a workflow gives it the goal's brief, evidence and references.

## Local and linked Universes

**New Universe** at the top of the list creates another one. Name it, tick its machines and choose **Create Universe**.

The desktop app opens an encrypted local Universe without signing in. A linked owner workspace can use that same graph while the coordinator is online. If a linked account has its own Universe, the map shows both with separate identifiers. Use **Copy to another Universe** to copy an entry and its original into the other graph. Copied entries start as reference material. A move to another coordinator and a [backup](move-coordinator.md) carry the local Universe with its key.

The map always shows System, Luma in the middle of the **Workflows** layer, and **Notes**, **Goals** and **Schedules**. These cannot be deleted or renamed. System's arrow leads into Luma, and arrows of the map lead from the Workflows layer to each of the three frames, to each theme with something that goes along (with more than four themes they share one trunk) and to each loose entry, fainter (with more than twelve, one arrow to all of them). An entry you keep to mentions, and one your own line joins to Luma or System, has none; you cannot draw or remove a line at them. Their names open their pages and a star opens that one item. Each frame shows the newest or first few (6 on a narrow screen, 12 otherwise) with the whole number; **more** adds 24 at a time, up to 96. Goals and schedules stand by title, notes by pinned and last change. Pressing System shows what it is and how much Luma holds. You can move the frames; a drag of the layer moves Luma with it. Pinch, on a touch screen or a trackpad, zooms about the point between the fingers, out as far as the whole Universe; one finger moves the map. A phone opens with the whole in view and keeps the view you chose; **Fit** brings the whole back.

## Key and coordinator access

Create a linked Universe while signed in to a Luma account backed by Supabase and a live access policy. Save the generated recovery key outside Luma, for example in your password manager. Open Universes in a second browser and enter that key to see the account's graph. The recovery key stays in the browser during unlock. There is no recovery if every copy of the key is lost.

When you unlock Universe in a linked owner workspace, Luma automatically syncs access to the paired coordinator. The coordinator verifies the account and encrypted graph before saving access in its private credential store. You can then open Universe directly on that machine.

Universe settings show when the coordinator’s session expires. Opening an unlocked Universe in the linked workspace renews sync when needed. While the session is active, scheduled runs can access relevant knowledge without the browser open. A scheduled task that explicitly references Universe needs that access to proceed. **Pause sync** clears the coordinator’s local access and keeps it paused until you choose **Resume sync**. Portal sign-out clears browser access. Provider and account access checks can limit background runs before the displayed expiry.

## Files and suggestions

An original of up to 25 MiB is preserved byte for byte in private Storage. Download it from its entry on another authorized surface. Originals in the linked Universe remain available when the source machine is offline. The local Universe serves originals from its coordinator. An entry goes along with a request as its text and the words read from its original. The original file itself does not go along.

Luma selects a discovered small model on the selected compatible provider when one is available. Universe settings allow choosing a discovered AI provider, model and effort override. Supported reasoning adapters apply the effort setting. Suggestions use a bounded excerpt and reviewable tags or a theme. Only the owner can use an entry as a standing instruction.

With **Self-improvement** on, Luma can file a lesson from a proven outcome as reference material, listed as **Learned by Luma**. You can edit or delete it, or undo the lesson. In 1.0.0 this goes on only in a Universe where Self-improvement had already run. Elsewhere, including a new Universe, nothing is learned. Turning it off stops it.

The System node explains how to ask about Luma Intelligence. As the owner, mention `@System` to include a short guide to what Luma can do. A coordinator can supplement this guide with its owner-only `universe-system-guidance.txt` beside its data file. Set the file to mode `0600`. Luma reads it as runtime guidance when System is explicitly mentioned. The System panel, reference catalogue, and public notes do not display the file or internal product prompts.

## Install

For self-hosting, follow [the Luma database setup](../supabase/README.md#install-on-your-own-hosted-project). The graph uses an atomic account-scoped encrypted document with a 4 MiB ciphertext limit. Postgres stores an opaque version for conflict detection. Storage names contain only the account namespace and an opaque original ID.

The graph stores titles, content, source references, themes, permissions, tracking of known paired machines, original metadata and proposals as ciphertext. The browser and enrolled coordinator decrypt and search in their trusted runtimes. Supabase can observe account IDs, opaque original IDs, sizes and database or Storage access activity.

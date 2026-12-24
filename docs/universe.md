# Universes

**Universes** is above **Constellation** in the owner sidebar. Open Universes with ⌘9 or Ctrl+9 and Constellation with ⌘⇧C or Ctrl+Shift+C. Use **Add entry** to save notes, chat or workflow references, skills, and originals. Add themes and link an entry to several themes. The same entry ID is shared across themes and survives renaming. Use **Add reference** or type `@` in a chat, goal or schedule, type `@` in a note, or add a reference to a step of a workflow.

## Local and linked Universes

**New Universe** at the top of the list creates another one. Name it, tick its machines and choose **Create Universe**.

The desktop app opens an encrypted local Universe without signing in. A linked owner workspace can use that same graph while the coordinator is online. If a linked account has its own Universe, the map shows both with separate identifiers. Use **Copy to another Universe** to copy an entry and its original into the other graph. Copied entries start as reference material. A move to another coordinator and a [backup](move-coordinator.md) carry the local Universe with its key.

## Key and coordinator access

Create a linked Universe while signed in to a Luma account backed by Supabase and a live access policy. Save the generated recovery key outside Luma, for example in your password manager. Open Universes in a second browser and enter that key to see the account's graph. The recovery key stays in the browser during unlock. There is no recovery if every copy of the key is lost.

When you unlock Universe in a linked owner workspace, Luma automatically syncs access to the paired coordinator. The coordinator verifies the account and encrypted graph before saving access in its private credential store. You can then open Universe directly on that machine.

Universe settings show when the coordinator’s session expires. Opening an unlocked Universe in the linked workspace renews sync when needed. While the session is active, scheduled runs can access relevant knowledge without the browser open. A scheduled task that explicitly references Universe needs that access to proceed. **Pause sync** clears the coordinator’s local access and keeps it paused until you choose **Resume sync**. Portal sign-out clears browser access. Provider and account access checks can limit background runs before the displayed expiry.

## Files and suggestions

An original of up to 25 MiB is preserved byte for byte in private Storage. Download it from its entry on another authorized surface. Originals in the linked Universe remain available when the source machine is offline. The local Universe serves originals from its coordinator. Explicit references and automatic matches can include a full UTF-8 original within the run's 16,000-byte Universe context budget. A coordinator Agent with an image-capable model can use one full JPEG up to 475 KiB. Other binary originals remain downloadable. A run that cannot use an explicitly selected original reports the limitation.

Luma selects a discovered small model on the selected compatible provider when one is available. Universe settings allow choosing a discovered AI provider, model and effort override. Supported reasoning adapters apply the effort setting. Suggestions use a bounded excerpt and reviewable tags or a theme. Only the owner can use an entry as a standing instruction.

With **Self-improvement** on, Luma can file a lesson from a proven outcome as reference material, listed as **Learned by Luma**. You can edit or delete it, or undo the lesson. In 1.0.0 this goes on only in a Universe where Self-improvement had already run. Elsewhere, including a new Universe, nothing is learned. Turning it off stops it.

The System node explains how to ask about Luma Intelligence. Mention `@System` to include a short guide to what Luma can do. A coordinator can supplement this guide with its owner-only `universe-system-guidance.txt` beside its data file. Set the file to mode `0600`. Luma reads it as runtime guidance when System is explicitly mentioned. The System panel, reference catalogue, and public notes do not display the file or internal product prompts.

## Install

For self-hosting, follow [the Luma database setup](../supabase/README.md#install-on-your-own-hosted-project). The graph uses an atomic account-scoped encrypted document with a 4 MiB ciphertext limit. Postgres stores an opaque version for conflict detection. Storage names contain only the account namespace and an opaque original ID.

The graph stores titles, content, source references, themes, permissions, tracking of known paired machines, original metadata and proposals as ciphertext. The browser and enrolled coordinator decrypt and search in their trusted runtimes. Supabase can observe account IDs, opaque original IDs, sizes and database or Storage access activity.

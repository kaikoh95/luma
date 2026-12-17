# Universe

Universe is available above Advanced in the owner workspace and coordinator dashboard. Use **Add entry** to save notes, chat or workflow references, skills, and originals. Add themes and link an entry to several themes. The same entry ID is shared across themes and survives renaming. Use the @ picker in Chat, Notes and workflow or diagram instructions. On a visual workflow, choose references in the instructions of the step that needs them.

## Key and coordinator access

Create Universe while signed in to a Luma account backed by Supabase and a live access policy. Save the generated recovery key outside Luma, for example in your password manager. Open Universe in a second browser and enter that key to see the account's graph. The recovery key stays in the browser during unlock. There is no recovery if every copy of the key is lost.

To give the paired coordinator access, unlock Universe in its linked owner workspace and open **Universe → Settings → Authorize coordinator**. The portal wraps the current Supabase access token to a one-use key published by the registered coordinator. The linked owner workspace separately sends an account-derived data key through Luma's encrypted task channel. The coordinator verifies both against the active Supabase account and encrypted graph before saving them in its local encrypted credential store. Use the OS account's private data directory. Platform key storage follows the coordinator's AI credential store conventions.

Universe settings show when coordinator authorization expires. **Renew access** uses the currently signed-in browser session. Sign in again first if that session is about to expire. While the lease is active, scheduled runs can access relevant Universe knowledge without the browser open. After expiry or revocation, scheduled and manual runs have no Universe access until the owner renews. A scheduled task that explicitly references Universe needs access to proceed. **Remove coordinator access** clears its local encrypted grant. The account owner can also revoke the underlying Supabase Auth session. Portal sign-out clears browser access. Provider and ACL availability can limit background runs before the displayed expiry.

## Files and suggestions

An original of up to 25 MiB is preserved byte for byte in private Storage. Download it from its entry on another authorized surface even when its source machine is offline. An explicit run reference can include a full UTF-8 original within the run's 16,000-byte Universe context budget. A coordinator Agent with an image-capable model can use one full JPEG up to 475 KiB. Other binary originals remain downloadable. A run that cannot use an explicitly selected original reports the limitation.

Luma selects a discovered small model on the selected compatible provider when one is available. Universe settings allow a connection ID, model and effort override. Supported reasoning adapters apply the effort setting. Suggestions use a bounded excerpt and reviewable tags or a theme. Self-improvement is enabled initially and reviews the overall Luma run once. Review, edit or dismiss a proposal in Universe. Only the owner can save a proposal or entry as standing instructions. Turning Self-improvement off stops automated retrospectives.

The System node has no inspect or export controls. For self-hosted coordinators, the product operator can install an owner-readable `universe-system-guidance.txt` in the coordinator data directory containing only approved guidance suitable for model use. Keep product-internal instruction sources out of that file. A coordinator without guidance reports that System consultation is unavailable.

## Install

Install the graph migration and apply [the Storage setup](../supabase/universe-storage.sql) once Storage is running. The same policies apply to both portal hosts and use the existing `luma` exposed schema. The bucket must be private and the project upload limit must allow 25 MiB plus 28 bytes for the AES-GCM envelope. The graph uses an atomic account-scoped encrypted document with a 4 MiB ciphertext limit. Postgres stores an opaque version for conflict detection. Storage names contain only the account namespace and an opaque original ID.

The graph stores titles, content, source references, themes, permissions, tracking of known paired machines, original metadata and proposals as ciphertext. The browser and enrolled coordinator decrypt and search in their trusted runtimes. Supabase can observe account IDs, opaque original IDs, sizes and database or Storage access activity.

# Portal accounts with Supabase

[New project](#configure-a-project) · [Sign-in methods](#select-the-methods-luma-offers) · [Move an existing portal](#move-a-portal-to-a-different-supabase-project) · [Rollback](#verify-and-roll-back)

Supabase Auth is optional. Without `supabase.json`, the [Mac portal installer](self-hosting.md#choose-portal-sign-in) uses direct Google sign-in. Each website access cookie lasts up to eight hours. A Passport login with database access checks can renew automatically. New accounts have no machine access.

## What follows the account

Open your profile at the bottom of the sidebar for **Settings** and **Sign out**. In a browser, signing out ends that browser session. On desktop it clears the local sign-in profile. Your computer stays paired and sync continues. Local data is still available to anyone using that OS account.

To revoke access across browsers, open **Constellation → People** on the main computer and disconnect the portal for that person. Each portal link represents an account. Browsers do not count as computers.

**Sign-in methods.** On hosted Luma, open **Settings → Account** to check your passkey, email and password, and Google sign-in. Choose a method to set it up or manage it on kaikoh.io. Web pages check the current browser session. The desktop app shows the status from the last confirmed sign-in on this computer. Choose **Refresh status** and confirm the matching code in your browser to update it. Earlier installations show **Not checked** until you do this. Signing out clears the local account details.

**Your computer.** Select **Local** in the desktop header or **Sign in** in the account menu. Check the account and compare the code in your browser. The computer appears under **Signed-in computers**. Choose **Pair this workspace** on the computer and confirm in the browser to use its machines. Already paired through a setup code? Sign in on the computer with the same verified account to keep the existing link.

**Another person.** On the main computer, open **Constellation → People**. Choose **Add member** or select **Add a computer** on an existing member’s row. Choose **More options → Pair web workspace**. Send the private link only to that person. They sign in, paste it under **Pair your workspace** and choose **Pair workspace**. The first verified account to redeem the link claims it. Use **Manage access** to grant specific actions. [Installed apps need their own invitation](sharing.md#pair-then-grant-access).

Setup codes and invitations last five minutes. Owners can still choose **Connect coordinator** for manual setup. Use **Settings → Link another Constellation** to add more. To migrate a saved browser pairing, choose **Link existing Constellation to my account** in the original browser.

New web pairings [require a browser key](#require-a-browser-key) by default. To use another browser, sign in and open your saved key file there. Existing links keep their settings. With a standard link, every browser signed in to the same verified account can use its authorized machines and read recent web chats. Luma checks the provider, project where applicable and user ID. An email match alone cannot transfer access.

Keep the coordinator online. It stores encrypted access details and recent web chats in its local `web-workspaces` directory. The portal relays encrypted messages in memory and keeps account, routing and permission records. For standard links, the portal operator can decrypt access details and web chats. Use a [portal you trust](self-hosting.md) because it supplies the code your browser runs.

When an agent is connected to Luma, the portal also keeps a record for each workspace. It holds a workspace ID, the opaque account ID of its owner, the opaque hash by which the portal already knows the computer, an epoch that goes up each time another computer becomes the coordinator, that coordinator's public host key, and the handles of agent connections: those the owner has ended, and those that are live while they are live. A handle is a random ID. The record holds no name, label, address, token, permission or content. With it, a connection that the owner ends at the portal stays ended while the computer is off, and a computer that comes back obeys the record before it answers an agent.

A Node portal keeps this record in `workspaces.json` in its data folder, beside `tasks.json`. A Cloudflare portal keeps it in tables of its own in the same Durable Object. Neither changes a file or a table that the portal already had. [Moving a Node portal to Cloudflare](cloud-hosting.md) does not take the record along, so `deploy.js migrate` and `deploy.js check` refuse a portal that holds one and move nothing.

Each Constellation link holds up to 128 KiB of encoded encrypted messages across all threads. A verified owner link also shows recent interactive conversations from the signed-in coordinator. The other side reads these in memory over the encrypted connection. Only messages sent from the browser enter its saved transcript. Delete messages where they were sent. This recent view is not a backup.

The coordinator and its verified owner workspace can **Stop** or **Steer** the latest active task in a shared chat from either side. Browser tasks offer **Stop** only. Approvals stay with the original sender. The coordinator retains up to 80 recent turns per sender plus active work. Closing a tab or signing out leaves that work running. The coordinator must be online to delete its copy. Usage, receipts and separate goals remain. See [AI and background chats](ai.md) for model access and external processing.

**A linked workspace can authorize work.** A signed-in browser can send supported direct commands to the linked Luma account’s own machines. Other accounts’ devices require an explicit grant and review. The workspace can start eligible routines, manage its schedules and request supervised Mac screen access with separate consent. Only a link to the coordinator owner’s Luma account can manage coordinator notes and timers or list tmux sessions on a Mac or Linux coordinator.

In **Advanced**, a linked owner workspace can also list sessions on a linked Mac or Linux desktop during approved screen sharing. [Attaching to tmux](install.md#attach-to-an-existing-tmux-session) lets the viewer type in existing sessions, even off screen. Granting the workspace **Full control** on a Mac coordinator extends this access to every browser that can open that link.

Choose a machine under **Run on** and describe the task in chat. In **History**, you can review an eligible proposal you sent to one of your own machines and confirm its exact action from the portal. Completed requests can become schedules.

Opening a chat restores its draft and selection in that tab. A new conversation with unsent text appears as **Unsent draft** in that tab. Reloading the page or signing out discards unsent drafts. Other browsers see the synchronized conversation once messages have been sent.

**History → Scheduled work** shows blocked runs first. Open one to inspect the exact step, including a draft you reopened from an earlier run. A pending approval stays available even after ten newer results arrive. Selecting an approval opens the request for review. Confirm it only after checking its device and contents.

**Clipboard** retrieves that Luma account’s shared clips directly from the coordinator through encrypted tasks. Senders must be installed devices with clipboard sync enabled. The browser can copy text and download attachments. Add or delete clips in the installed app, including [paired phones](mobile.md#sync-copied-items). See the [workspace guide](install.md#use-clipboard-across-devices).

Sign-out ends the current login. **Remove Constellation access for this account** revokes the selected link across browsers and removes older copies on the portal. If the coordinator is offline, ask its owner to remove the web pairing under **Constellation → People** and check active work. Web pairings remain until revoked or disconnected. Update the coordinator and portal together to renew active links from older versions. Expired links require a new invitation.

## Require a browser key

1. In a trusted browser, leave **Require a browser key** checked when pairing. Turning it off creates a standard link.
2. Choose **Save key file**. Keep the encrypted `.lumakey` file private. To save another copy, open the Constellation in a browser that already has access and choose **Settings → Account → Save browser key**.
3. In another trusted browser, sign in to the same account on the same portal. With the coordinator online, open the locked Constellation and select **Choose key file**. The browser checks the file locally and remembers an encrypted copy.

Signing out keeps the local copy. Clearing site data can erase it. If you lose every copy, choose **Link settings → Remove this Constellation link** on the locked Constellation and pair again. Removal revokes the link across browsers. Luma cannot recover old protected chats.

Your browser creates an extra key for this link and its web chats. It stores an encrypted copy locally and checks the backup file on your device. The account key alone cannot unlock these records. The coordinator still reads your requests to do the work.

## Upgrade from an earlier portal

Update both the portal and coordinator to 0.6.29 or later. Old encrypted access records and transcript files on the portal are read-only. The connected coordinator automatically saves them locally and reads them back before confirming the transfer. The portal then removes its copies. A failed transfer can retry without overwriting different local work. Revocation or expiry also removes the old records. A link to an older coordinator may still open existing history, but cannot sync new messages until the coordinator is updated.

## Database access checks

The hosted configuration uses a second access check in Supabase. This requires a live session and its own unexpired, unrevoked row in `luma.pool_access`. The portal also checks its local coordinator-approved grant on every linked request. Adding a database row alone grants no access. Only the coordinator decides whether to allow the requested operation.

1. Apply the [base schema](../supabase/migrations/202612150001_luma_pool_access.sql) once, then the [durable pairing migration](../supabase/migrations/202612150002_luma_durable_pairing.sql) before linking a Constellation on 0.6.31. For an existing Luma schema, apply only the second migration. It preserves active grants and leaves revoked and expired grants inactive.
2. In **Data API → Settings**, add `luma` to the [exposed schemas](https://supabase.com/docs/guides/api/using-custom-schemas), preserving existing selections. Leave the extra search path unchanged. Check that anonymous users cannot read the table and that [row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security) is enabled.
3. Set `"acl": true` in the server configuration before linking Constellations. With this setting, missing authentication, database errors and mismatched identities all deny access. Existing sessions need a fresh sign-in. A non-ACL registry entry alone will be invisible until relinked. Do not disable this setting on a live ACL deployment, because Supabase revocations would cease to apply.
4. The portal uses the signed-in person's short-lived access token, protected by encrypted HttpOnly cookies bound to the same login. The access cookie expires with that token or after eight hours, whichever comes first. For Passport logins, a separate encrypted HttpOnly cookie holds the renewal credential for up to 30 days after sign-in or the last successful renewal. The portal exchanges it with the configured Passport client as needed and verifies the renewed identity before updating the access cookies. Sign out clears both cookies. Existing sessions get renewal after their next Passport sign-in.
5. To revoke access, use the workspace or the coordinator. Administrators can mark a grant revoked in the database to deny future linked requests. Coordinator removal takes effect locally even if an old database row remains. Expired rows are cleaned up on the next registration for the account.

## Configure a project

Use a dedicated Supabase project for a separate set of user accounts. Auth users and provider settings apply across the project. Creating a database schema does not isolate accounts. Luma uses [Supabase Auth](https://supabase.com/docs/guides/auth/managing-user-data) for identity. With database access checks enabled, application records are confined to the `luma` schema. Review existing project access before enabling a shared project.

1. In [URL Configuration](https://supabase.com/docs/guides/auth/redirect-urls), use `https://luma.kaikoh.io/` for the Site URL. Allow the exact redirects `https://luma.kaikoh.io/` and `https://luma.kaikoh.io/?auth=recovery`. Preserve the redirect destination in confirmation and reset emails.
2. For email and password, enable the email provider and **Confirm Email**. Disabling confirmation implicitly marks emails as confirmed. Set **Allow new users to sign up** according to the project’s registration policy. Leave anonymous login off. See [Auth settings](https://supabase.com/docs/guides/auth/general-configuration).
3. For public email delivery, configure and test [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp). Supabase’s default sender restricts delivery to project team members. Keep unavailable flows hidden using the switches below.
4. For [Google through Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), authorize the JavaScript origin `https://luma.kaikoh.io` and the project’s exact OAuth redirect URI `https://<project-ref>.supabase.co/auth/v1/callback` in Google. Enter the OAuth client ID and secret in Supabase’s Google provider settings only.

## Select the methods Luma offers

Save the following template as `~/Library/Application Support/LumaPortal/supabase.json` with permissions `0600`. Replace both placeholders with the canonical HTTPS project URL, without a trailing slash, and its [publishable key](https://supabase.com/docs/guides/getting-started/api-keys). Luma exposes these values to the browser. Never put service-role keys, OAuth secrets, SMTP credentials, database passwords or tokens in this file or the repository.

```json
{
  "url": "https://<project-ref>.supabase.co",
  "publishableKey": "sb_publishable_<replace-with-public-key>",
  "acl": true,
  "email": true,
  "signup": false,
  "recovery": false,
  "google": false,
  "passkeys": false
}
```

This example allows existing confirmed users to sign in with a password. Enable at least one method. The switches control Luma’s interface. Enforce access policy in Supabase itself.

- Keep `signup: false` until registration, email confirmation and delivery work. Keep `recovery: false` until reset email and its callback work. Set both to false if SMTP or confirmation is unavailable. With `email: true`, omitting either switch enables its flow. Closing registration can still leave working recovery available for existing users.
- Set `google: true` after configuring the provider. Supabase handles this Google flow.
- [Passkeys are experimental](https://supabase.com/docs/guides/auth/passkeys). Enable them in Supabase with display name **Luma**, relying party ID `luma.kaikoh.io` and origin `https://luma.kaikoh.io`. Only set `passkeys: true` with this exact configuration. Keep a second sign-in method available. Changing the relying party ID invalidates enrolled passkeys.

### Optional Passport sign-in

For a portal using a shared Kai Koh account, register Luma as a **public** client on the same project's [Supabase OAuth server](https://supabase.com/docs/guides/auth/oauth-server/oauth-flows). Set token endpoint authentication to `none` and the redirect URI to the exact portal root, including the final slash, `https://luma.kaikoh.io/`. The account site must handle consent for the registered client.

Add the public client UUID as `passportClientId` in the private portal configuration above and reinstall the portal. Never put a client secret in this file.

With Passport enabled, **Sign in with kaikoh.io** is the only sign-in option. Users create accounts and recover passwords on kaikoh.io. The workspace **Settings → Account** page opens **Sign-in methods** in a separate tab so drafts stay in place. Luma shows passkey, password and Google status and links to [kaikoh.io/account](https://kaikoh.io/account) for changes.

With `acl` enabled, the portal calls the optional `public.kaikoh_sign_in_methods()` RPC using the verified user session. It expects boolean fields `passkey`, `password` and `google`. If the session has no ACL proof or the RPC is unavailable, the links still work and statuses read **Unavailable**.

A passkey tied to the Luma origin cannot be used on the shared origin. Users can sign in with another method on kaikoh.io and add a passkey there.

For an independent portal, omit `passportClientId` to use the portal’s own Google, email and passkey settings.

**Sign in with kaikoh.io** requests `openid email profile`. Complete sign-in in the same tab within ten minutes. The browser keeps a one-use state and S256 PKCE verifier in that tab and returns to the requested workspace panel. Luma issues its own session. On the hosted portal, choosing **Sign out** clears Luma first, then signs out of kaikoh.io in this browser. Other apps keep their own sessions. If Luma can’t confirm the second step, open [your Kai Koh account](https://kaikoh.io/account) and sign out there. Session expiry, switching accounts and self-hosted portals do not trigger this extra step. All existing pairing and machine permissions still apply.

## Move a portal to a different Supabase project

An existing portal uses the verified project and user ID to identify the account and create its encryption key. A project URL change alone breaks that continuity. Back up the private portal configuration, key, state and coordinator data together before changing projects. Keep the same portal origin. Preserve the destination’s Site URL and existing providers, then add your portal’s exact callback URL to the [redirect allowlist](https://supabase.com/docs/guides/auth/redirect-urls).

Verify control of both accounts with the identity provider. An email match alone is insufficient. Install the Luma migrations in the destination and enable the [custom schema](https://supabase.com/docs/guides/api/using-custom-schemas). Transfer only the owner’s current unrevoked grants under the verified destination UUID. Keep the same opaque grant IDs. Do not transfer passwords, sessions, disabled grants or unrelated application data.

In the private server configuration with `acl` enabled, set `preservedFor` to the exact destination Supabase origin and `preservedSubjects` to a one-to-one object mapping each verified destination UUID to `supabase:<prior-project-ref>:<prior-user-uuid>`. Keep the mapping private and backed up. Luma checks the new login and new database policies for every linked Constellation. The old subject is used for workspace ownership and its encryption key. Changing the mapping requires a fresh login.

Verify a fresh login, existing machine, access revocation and history before retiring the previous configuration. If the transition fails, restore the previous configuration and matching state. Reconcile any subsequent revocations before restoring access.

## Verify and roll back

1. Save the previous provider settings privately. Run the [installation checks](self-hosting.md#test-and-deploy), including `npm run check` and `./scripts/check-portal-macos.sh`, then `./scripts/portal-macos.sh`. Repeat installation after configuration changes.
2. In a fresh browser profile, check which buttons appear and test each enabled method. Complete Google in the initiating tab. Open the newest confirmation or reset link in the same browser profile within 30 minutes. To test passkeys, choose **Add a passkey** immediately after signing in, then sign out and sign back in with it.
3. Test a new account and a linked account in separate browser profiles. Luma verifies a fresh access token with the configured project and requires a matching confirmed email and user ID. Passwords go directly to Supabase. The browser must sign in again after enabling database access checks.
4. Before changing authentication modes, revoke active coordinator grants. To roll back, restore the previous provider settings and keep database access checks enabled on ACL deployments. Rerun the installer and verify sign-in in a fresh browser. Keep the portal key, registry and transcripts together. Changing providers leaves the previous identity’s grants in place until revoked or expired. Issue new invitations for a new identity and revoke superseded grants on the coordinator.

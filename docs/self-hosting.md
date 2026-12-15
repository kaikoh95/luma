# Self-host the Luma portal on macOS

This guide is for the operator of **luma.kaikoh.io**. People installing Luma can follow the [device setup guide](install.md#encrypted-luma-sync-across-networks). Direct private-network pairing works independently of the portal.

Run **one** copy of [the portal server](../site/server.js) on a Mac that stays awake, online and logged in. A dedicated `cloudflared` tunnel routes only `luma.kaikoh.io` to the server’s private Unix socket. Unmatched tunnel hostnames return 404. The public site serves a fixed set of assets, the web workspace, `/api/session` and `/api/tasks`. Keep the coordinator’s local dashboard, pairing listener and private-network services out of the tunnel.

The server, website, coordinator and published clients expect the exact origin `https://luma.kaikoh.io`. A fork using another domain needs matching changes across those components, authentication redirects, tunnel rules and client builds before issuing invitations.

## Who has access

| Role | Authority |
| --- | --- |
| Portal operator | Runs the website, protects its cookie and routing key, and maintains the tunnel. The service can observe addresses, routing relationships, timing and message sizes. |
| Signed-in portal user | Gets a website session and can generate a one-use coordinator setup code. A new account has no machine access. Later sign-ins restore existing pool links and recent web chats in any browser. |
| Coordinator owner | Enters the setup code locally, creates Luma accounts, issues app and workspace invitations and chooses which actions to share. The coordinator reads requests and enforces access. |
| Paired app or web workspace | Supported requests to machines on the same account can run immediately. Actions on another account’s machines require a grant and review. Screen assistance requires an eligible Mac, permission for that account and approval on the Mac for each session. |

Paired clients and the coordinator encrypt tasks for delivery. The portal also stores encrypted workspace access details and recent web chats. It derives an account key from its private root key, portal origin and verified identity. **Operators must protect both the deployment and the key.** The server can derive the decryption key during a login and serves the browser code. Users depend on the portal and identity provider to protect their data. Installed app chats stay separate. A linked portal workspace can retrieve synced clips and download attachments from that account’s installed devices through encrypted tasks. Each sender must still have clipboard sync enabled. Direct clients can add or delete items. Only a pool owner link can manage coordinator notes and timers. See [pool access](portal-accounts.md).

## Prepare the host

1. Install Node.js 24, npm, Python 3 and `cloudflared`. Use a logged-in macOS account with access to the repository and its own private application data. Run commands from the repository root as that user.
2. On a trusted administration machine, create a [locally managed Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/) dedicated to this hostname. Securely transfer only that tunnel’s JSON credential to the host. Keep the broader account certificate separate. [Cloudflare explains the different permissions](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/tunnel-permissions/).
3. Set `TUNNEL_CREDENTIAL` to the private source filename in your shell. For a **new** installation, prepare the inputs below. Keep them outside the repository and any synced folder.

```sh
umask 077
base="$HOME/Library/Application Support/LumaPortal"
mkdir -p "$base"
chmod 700 "$base"
install -m 600 "${TUNNEL_CREDENTIAL:?Choose the dedicated tunnel credential}" "$base/tunnel.json"
```

## Choose portal sign-in

**Supabase Auth** supports existing email accounts, optional registration and recovery, Google OAuth and experimental passkeys. Follow [Portal accounts](portal-accounts.md) to configure the project and place `supabase.json` in the portal directory. The installer builds the browser client when this file exists. It takes precedence over direct Google sign-in.

**Direct Google sign-in** works when `supabase.json` is absent. Create a [Google OAuth web application](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) with authorized JavaScript origin `https://luma.kaikoh.io`. Set `GOOGLE_CLIENT_ID` to the public web client ID and run the following in the same shell. Keep client secrets off this host.

```sh
printf '%s\n' "${GOOGLE_CLIENT_ID:?Set the web client ID}" > "$base/google-client-id"
chmod 600 "$base/google-client-id"
```

## Test and deploy

Install dependencies and run the isolated checks. The tests use synthetic identities, local listeners and temporary files. The sandbox test verifies separation between web and tunnel files. The browser test requires Chrome or Playwright Chromium.

```sh
npm ci --ignore-scripts
npm ci --prefix site --include=dev --ignore-scripts
npm --prefix site run build
bash -n scripts/portal-macos.sh
./scripts/check-portal-macos.sh
node --check site/server.js
node --test site/*.test.js tests/cloud.test.js
node tests/portal-account-ui.js
```

Run `./scripts/portal-macos.sh` to install or update. Set `LUMA_NODE` if the Node 24 executable differs from the one on your path. The [installer](../scripts/portal-macos.sh) stages a copy of Node, public assets and production dependencies. It creates the tunnel configuration and two per-user LaunchAgents, validates ingress, starts the web process and checks the session API over the socket. It starts the tunnel agent if needed. An already running tunnel keeps its loaded configuration.

The installer takes an exclusive lock in the portal folder and stages one update in `build.pending`. It keeps the previous app through the startup checks, then removes the staging folder. If startup fails, the installer attempts to restore the app and configuration. A forced shutdown or incomplete restore can leave `build.pending` behind. Inspect it before retrying. It may contain the only previous copy of the app or service configuration. The installer refuses to overwrite it. Portal state stays in a separate directory.

The web agent uses the portal directory’s private `state` folder as `LUMA_PORTAL_DATA`. Its socket is `state/portal.sock`. The generated `cloudflared.yml` sets the expected host header and routes to that socket. The server requires the forwarded HTTPS scheme for API access and a valid Cloudflare client address. Keep the socket private so only trusted local processes can supply these headers.

The installer leaves DNS to the administrator. Pass the portal configuration and exact tunnel UUID to the DNS command, then check the destination in Cloudflare. A default cloudflared configuration may point to an unrelated tunnel. When the local check passes, [route only the exact hostname](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/) to the dedicated tunnel. During migration, coordinate the cutover with the previous host. Avoid wildcard routes and parallel portal instances.

**Verify the public service separately.** Use a designated test account with no previous grants.

1. Sign in and open the [web workspace](https://luma.kaikoh.io/workspace). Choose **Connect coordinator** and enter the code in the test coordinator’s **Luma sync** panel. Confirm registration alone leaves the account without machines.
2. On the coordinator, issue a **Pair web workspace** invitation for the test account. Choose **Link pool** on the portal and verify only authorized machines appear. No desktop update is needed for existing Luma sync installations.
3. Send a harmless chat message. Sign in to the same verified account in a second browser. Check that the selected pool and recent chat are available without another invitation. Confirm a different account cannot see either.
4. Choose **Settings → Remove pool access for this account** on the test pool. Refresh both browsers and verify the link and its transcript are gone.

If startup fails, inspect `web.log` and `tunnel.log` privately under the portal directory. The installer rejects socket paths of 104 bytes or more. If the web startup check times out, the installer attempts to restore the previous application. A successful socket check verifies only local startup. For public errors also check DNS, tunnel status, the exact host and the provider’s redirects. See [account verification and rollback](portal-accounts.md#verify-and-roll-back).

## Availability and limits

The portal’s web and tunnel agents start at macOS login. The optional [portal monitor](portal-monitor.md) checks for stalled services. The separate [Mac login helper](mac-login.md) starts the desktop app if this Mac also runs a coordinator.

[The inbox](../site/lib/tasks.js) runs in one Node process. Both ends must reach that process. Sleep, logout, a restart or loss of connectivity interrupts pending work. Check **Activity** on the coordinator before retrying a timed-out action. A missing reply can occur after an action ran.

| Resource | Limit |
| --- | --- |
| Website session | Encrypted, Secure, HttpOnly cookie, up to 8 hours |
| Setup code and pending route | 5 minutes each. A setup code works once. |
| Coordinator registration | 30 days. Activated routes expire with their registration. |
| Web workspace | Up to 16 pool links per portal identity |
| Web chat history | 128 KiB of encrypted, base64url-encoded data per link, shared by all chats. Oldest messages drop off first. |
| Coordinators and routes | 128 coordinators, 64 routes per coordinator, 2,048 routes total |
| In-flight tasks | 24 per coordinator, 256 total, up to 8 per receive |
| Encrypted request and reply | 32 KiB and 768 KiB respectively, measured after base64url encoding |
| Waits | Send waits up to 38 seconds. Receive waits up to 39 seconds. Coordinators with paired clients keep an outbound request open while idle. |

The server caps connections at 512. Rate limits include six setup codes per portal identity per hour and 150 sends per route per minute. Back off on HTTP 429. Delivery queues and unredeemed codes live in memory. The web workspace saves conversation history separately on disk.

## Back up, migrate and revoke

- **Back up state together.** Protect `state/cookie.key`, `state/tasks.json`, `state/transcripts/` and the active provider settings (`supabase.json` or `google-client-id`) in an encrypted backup. The registry includes keyed credential hashes, routes, account links, encrypted access details and expiry times. The transcript directory contains encrypted snapshots. Restoring mismatched files can lose access or restore deleted conversations. Store the tunnel credential separately. Skip the socket, logs and staged application copies. Back up coordinator data independently.
- **Migrate from another portal address.** Update clients to builds that use this origin. After reviewing outstanding work, disconnect the old sync registration. Sign in again, register the coordinator and issue fresh invitations. Links from other origins cannot be reused.
- **Move to another Mac.** Drain active work. Stop both old agents with the commands below, then take a final backup. Restore the matching state files on the new host before first launch, with private directories and owner-only files. Install the same provider settings and dedicated tunnel credential, run the installer and verify the public service. Keep the previous host offline to prevent split delivery. An old registry backup may restore withdrawn grants, so reconcile revocations before reconnecting.
- **Remove access.** Sign-out ends the current login only. A user can remove a pool for their account in workspace Settings. The owner can revoke the workspace in **Accounts** on the coordinator. Removing a link or letting it expire revokes it across browsers and deletes the corresponding portal transcript. **Disconnect sync** unpairs the coordinator’s sync clients and removes their pending work, goals and schedules. Direct pairings stay connected.
- **Replace compromised credentials.** Stop the affected agents first. Replace a compromised tunnel credential through Cloudflare and update the private input before rerunning the installer. For a portal key compromise, retire the key, registry and transcripts together. A fresh key invalidates prior sessions and routing proofs and cannot unlock old transcripts. Reconnect coordinators and issue new invitations. Never publish credentials, invitation links, private logs or backups.

To stop the agents for maintenance in the logged-in user’s session, run the following commands. Rerun the installer to bring them back. For permanent retirement also remove their LaunchAgent definitions and withdraw the dedicated DNS route.

```sh
domain="gui/$(id -u)"
launchctl bootout "$domain/io.kaikoh.luma.portal.tunnel"
launchctl bootout "$domain/io.kaikoh.luma.portal.web"
```

# Self-host the Luma portal on macOS

This guide is for the operator of **luma.kaikoh.io**. People installing Luma can follow the [device setup guide](install.md#encrypted-luma-sync-across-networks). Direct private-network pairing works independently of the portal.

Run **one** copy of [the portal server](../site/server.js) on a Mac that stays awake, online and logged in. A dedicated `cloudflared` tunnel routes only `luma.kaikoh.io` to the server’s private Unix socket. Unmatched tunnel hostnames return 404. The public site serves a fixed set of assets, the web workspace, `/api/session` and `/api/tasks`. Keep the coordinator’s local dashboard, pairing listener and private-network services out of the tunnel.

The server, website, coordinator and published clients expect the exact origin `https://luma.kaikoh.io`. A fork using another domain needs matching changes across those components, authentication redirects, tunnel rules and client builds before issuing invitations.

## Who has access

| Role | Authority |
| --- | --- |
| Portal operator | Runs the website, protects its cookie and routing key, and maintains the tunnel. The service can observe addresses, routing relationships, timing and message sizes. |
| Signed-in portal user | Gets a website session and can generate a one-use coordinator setup code. **Signing in alone grants no device access, machine management or screen control.** |
| Coordinator owner | Enters the setup code locally, creates Luma accounts, issues separate app or browser invitations and chooses which actions to share. The coordinator reads requests and enforces access. |
| Paired app or web workspace | Can request actions allowed for its Luma account. A destination can require local review. Screen assistance requires an eligible Mac, permission for that account and approval on the Mac for each session. |

Paired clients and the coordinator encrypt task contents before sending them. The portal handles opaque messages. A browser user still trusts the operator to serve the correct workspace JavaScript. Protect deployment access accordingly. Shared clipboard history and file transfer require a direct connection.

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
node --test site/auth.test.js site/supabase.test.js site/tasks.test.js site/portal.test.js tests/cloud.test.js
node tests/portal-account-ui.js
```

Run `./scripts/portal-macos.sh` to install or update. Set `LUMA_NODE` if the Node 24 executable differs from the one on your path. The [installer](../scripts/portal-macos.sh) stages a copy of Node, public assets and production dependencies. It creates the tunnel configuration and two per-user LaunchAgents, validates ingress, starts the web process and checks the session API over the socket. It starts the tunnel agent if needed. An already running tunnel keeps its loaded configuration.

The web agent uses the portal directory’s private `state` folder as `LUMA_PORTAL_DATA`. Its socket is `state/portal.sock`. The generated `cloudflared.yml` sets the expected host header and routes to that socket. The server requires the forwarded HTTPS scheme for API access and a valid Cloudflare client address. Keep the socket private so only trusted local processes can supply these headers.

The installer leaves DNS to the administrator. Pass the portal configuration and exact tunnel UUID to the DNS command, then check the destination in Cloudflare. A default cloudflared configuration may point to an unrelated tunnel. When the local check passes, [route only the exact hostname](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/) to the dedicated tunnel. During migration, coordinate the cutover with the previous host. Avoid wildcard routes and parallel portal instances.

**Verify the public service separately.** Open [the homepage](https://luma.kaikoh.io) in a fresh browser profile, sign in and open [Web workspace](https://luma.kaikoh.io/workspace). Before pairing, confirm the profile has no machine access. Use **Connect coordinator**, enter the code in the test coordinator’s **Luma sync** panel, then issue a separate **Pair web workspace** invitation for a test account. Join the workspace and verify only the intended machines appear. Use **Unpair** to remove the test browser.

If startup fails, inspect `web.log` and `tunnel.log` privately under the portal directory. The installer rejects socket paths of 104 bytes or more. If the web startup check times out, the installer attempts to restore the previous application. A successful socket check verifies only local startup. For public errors also check DNS, tunnel status, the exact host and the provider’s redirects. See [account verification and rollback](portal-accounts.md#verify-and-roll-back).

## Availability and limits

The portal’s web and tunnel agents start at macOS login. The optional [portal monitor](portal-monitor.md) checks for stalled services. The separate [Mac login helper](mac-login.md) starts the desktop app if this Mac also runs a coordinator.

[The inbox](../site/lib/tasks.js) runs in one Node process. Both ends must reach that process. Sleep, logout, a restart or loss of connectivity interrupts pending work. Check **Activity** on the coordinator before retrying a timed-out action. A missing reply can occur after an action ran.

| Resource | Limit |
| --- | --- |
| Website session | Encrypted, Secure, HttpOnly cookie, up to 8 hours |
| Setup code and pending route | 5 minutes each. A setup code works once. |
| Coordinator registration | 30 days. Activated routes expire with their registration. |
| Coordinators and routes | 128 coordinators, 64 routes per coordinator, 2,048 routes total |
| In-flight tasks | 24 per coordinator, 256 total, up to 8 per receive |
| Encrypted request and reply | 32 KiB and 768 KiB respectively, measured after base64url encoding |
| Waits | Send waits up to 38 seconds. Receive waits up to 39 seconds. Coordinators with paired clients keep an outbound request open while idle. |

The server caps connections at 512. Rate limits include six setup codes per portal identity per hour and 150 sends per route per minute. Back off on HTTP 429. The portal keeps unredeemed codes, waiting connections, task payloads, replies and counters in memory only.

## Back up, migrate and revoke

- **Back up state together.** Protect `state/cookie.key`, `state/tasks.json` and the active provider settings (`supabase.json` or `google-client-id`) in an encrypted backup. The server creates the key on first start. The registry appears after registration and contains keyed credential hashes, routing relationships and expiry times. The key protects sessions and derives those hashes. Store the dedicated tunnel credential separately. Skip the socket, logs and staged application copies. Back up coordinator data independently.
- **Migrate from another portal address.** Update clients to builds that use this origin. After reviewing outstanding work, disconnect the old sync registration. Sign in again, register the coordinator and issue fresh invitations. Links from other origins cannot be reused.
- **Move to another Mac.** Drain active work. Stop both old agents with the commands below, then take a final backup. Restore the matching state files on the new host before first launch, with private directories and owner-only files. Install the same provider settings and dedicated tunnel credential, run the installer and verify the public service. Keep the previous host offline to prevent split delivery. An old registry backup may restore withdrawn grants, so reconcile revocations before reconnecting.
- **Remove access.** Use **Unpair** in the workspace or remove the device on the coordinator. Sign-out ends the current session. A remembered browser stores an encrypted copy for the next sign-in by that same user. Forgetting a browser removes the local copy. **Disconnect sync** on the coordinator unpairs its sync clients and removes their pending work, goals and schedules. Direct pairings stay connected.
- **Replace compromised credentials.** Stop the affected agents first. Replace a compromised tunnel credential through Cloudflare and update the private input before rerunning the installer. For a portal key compromise, retire the key and registry together. A fresh key invalidates prior sessions and routing proofs. Reconnect coordinators and issue new invitations. Never publish credentials, invitation links, private logs or backups.

To stop the agents for maintenance in the logged-in user’s session, run the following commands. Rerun the installer to bring them back. For permanent retirement also remove their LaunchAgent definitions and withdraw the dedicated DNS route.

```sh
domain="gui/$(id -u)"
launchctl bootout "$domain/io.kaikoh.luma.portal.tunnel"
launchctl bootout "$domain/io.kaikoh.luma.portal.web"
```

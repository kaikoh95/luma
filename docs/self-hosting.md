# Self-host the Luma portal

Choose your setup first.

| Goal | What to do |
| --- | --- |
| Private network | [Pair directly](install.md#connect-another-device) and leave Luma sync off. No domain required. |
| Existing portal, new computer | [Move hosts](#move-hosts). Keep the hostname and paired apps. |
| Portal without an always-on web server | [Deploy or migrate to a Cloudflare Worker](cloud-hosting.md) with Supabase sign-in. |
| Portal on a Mac or Linux machine | [Configure your domain](#clone-and-set-the-exact-origin), [set up sign-in](#choose-portal-sign-in), [build](#test-and-deploy) and [verify pairing](#verify-a-fresh-installation). |

This guide covers Cloudflare Tunnel on an always-on [Mac](#start-the-mac-portal-and-connect-dns) or [Linux machine](#run-the-portal-manually-on-linux). In either hosting setup the portal handles sign-in and encrypted delivery. Your coordinator runs tasks, checks permissions and stores your data.

```text
Browser → https://portal.example.org → Cloudflare Tunnel → private Unix socket → portal
Coordinator → outbound HTTPS to https://portal.example.org/api/tasks
```

**Never point the tunnel at the coordinator.** The private dashboard at `127.0.0.1:9043`, pairing listener on 9044 and optional Tailscale service on 9443 stay private. The tunnel connects to a [local Unix socket](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/). The portal has no local TCP port. Run only one instance per portal because delivery queues live in memory.

## Clone and set the exact origin

You need a DNS zone in Cloudflare, a dedicated hostname with working HTTPS, a GitHub repository you control for desktop builds, and either a Google OAuth web client or a Supabase project. Domain registration, hosting, email and model providers may cost money. The Mac installer uses Node.js 26, npm, Git, Python 3 and `cloudflared`.

1. Fork [the Luma source](https://github.com/kaikoh95/luma) and choose a trusted version. Start with an otherwise unmodified checkout of that source. Replace both example values below with your domain and fork.
2. Preview the affected files. Confirm the two destinations before using `--apply`. The tool accepts a lowercase HTTPS DNS origin with no path, port or trailing slash. Use the repository's HTTPS page URL without `.git`.

```sh
origin=https://portal.example.org
repository=https://github.com/your-org/luma
git clone "$repository.git" luma-self-hosted
cd luma-self-hosted
git status --short
node scripts/configure-portal.js "$origin" --repository "$repository"
node scripts/configure-portal.js "$origin" --repository "$repository" --apply
git diff --stat
git diff
```

[The script](../scripts/configure-portal.js) edits source files only. Review the diff, build, then run `--check` below. Each build trusts one origin. To upgrade, reapply the configuration to a fresh checkout. Avoid global replacements because the legacy registration check must retain the original hostname.

**Switching an existing installation?** Finish outstanding work and back up the coordinator. Disconnect sync in the old build before changing origin, or start with a separate OS user and a fresh profile. Disconnecting removes sync pairings and their pending work, goals and schedules. Direct pairings stay connected. Issue new invitations after registering with the new portal. A domain change also requires updating identity-provider settings and re-enrolling passkeys.

## Prepare the host

On a trusted administration machine, create a [locally managed Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/) for this hostname. For example, sign in to the account managing `example.org` and create a tunnel named `luma-portal`.

```sh
cloudflared tunnel login
cloudflared tunnel create luma-portal
```

Record the tunnel UUID. Transfer only the tunnel's UUID-named JSON credential securely to the Mac. Keep the more powerful [account certificate](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/tunnel-permissions/) on the administration machine. On the Mac, set `TUNNEL_CREDENTIAL` to the private file path. Use a dedicated macOS user for a new installation. The service names and data directory are shared by all builds under one user.

```sh
umask 077
base="$HOME/Library/Application Support/LumaPortal"
mkdir -p "$base"
chmod 700 "$base"
install -m 600 "${TUNNEL_CREDENTIAL:?Choose the dedicated tunnel credential}" "$base/tunnel.json"
```

## Choose portal sign-in

Choose one method and configure it for your exact hostname. Keep private configuration outside the repository and synced folders.

**Direct Google sign-in** works without Supabase. Create a [Google OAuth web application](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) with authorized JavaScript origin `https://portal.example.org` and configure the intended audience. Set `GOOGLE_CLIENT_ID` to the public web client ID. The portal needs no Google client secret.

```sh
printf '%s\n' "${GOOGLE_CLIENT_ID:?Set the web client ID}" > "$base/google-client-id"
chmod 600 "$base/google-client-id"
```

**Supabase Auth** takes precedence when `$base/supabase.json` exists. Follow [Portal accounts](portal-accounts.md#configure-a-project) for the file template, email confirmation, recovery, Google, experimental passkeys and optional database access checks. Auth users and policies apply to the entire project. Use its canonical project URL and public `sb_publishable_` key only. If enabling `acl`, apply both Luma migrations in order, including [durable pairing](../supabase/migrations/202612150002_luma_durable_pairing.sql). Check [database permissions](portal-accounts.md#database-access-checks).

- Set the [Site URL and allowed redirects](https://supabase.com/docs/guides/auth/redirect-urls) to your exact root `https://portal.example.org/`. Also allow `https://portal.example.org/?auth=recovery` for password resets. Disable signup and recovery in the configuration until registration, delivery and confirmation work.
- For [Google through Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), register the same JavaScript origin with Google and use the project's exact `https://<project-ref>.supabase.co/auth/v1/callback` redirect URI. Enter the OAuth secret in Supabase only.

## Test and deploy

Run these checks in the configured checkout on the Mac. The sandbox check installs the portal into a temporary home folder with the installer, starts the web process with its launch command and asks it for an answer over the private socket. It leaves the real portal, its LaunchAgents and the tunnel alone.

```sh
npm ci --ignore-scripts
npm ci --prefix site --include=dev --ignore-scripts
npm --prefix site run build
node scripts/configure-portal.js "$origin" --repository "$repository" --check
node scripts/sync-setup-prompt.js --check
npm run check
bash -n scripts/portal-macos.sh
./scripts/check-portal-macos.sh
```

### Build the coordinator and desktop clients

Build from these configured sources. **Upstream releases use the upstream portal.** A published app, cached installer or older private download can still point there. The portal can serve its own web workspace before you distribute any desktop installers.

- For a source coordinator, run `npm start` on the chosen machine and open the private URL it prints **on that computer only**. Keep the terminal open. Native Mac controls require the [Mac helpers](../mac/README.md).
- For a movable Mac app, install Xcode developer tools and a standalone Node 26 distribution with its license. Run `./mac/build.sh --bundle` and use `mac/bin/Luma.app`. Set `LUMA_NODE` to the standalone executable if necessary. Quit any other local coordinator before opening it.
- For Windows and Linux, use the [portable packaging guide](../scripts/package-coordinator.md). Rebuild both the Windows executable and its bundled coordinator. Use your own `/workspace` in a phone browser.

Before advertising downloads, publish only matching builds and [checksum manifests](../scripts/build-release.md) under the tag in `web/release.js` in your repository. The site also points to its latest desktop release. Replace old private installers and regenerate any setup handouts. Verify the package links, setup prompt, privacy notice and branding for your deployment. The configuration tool cannot check repository ownership or published files.

### Start the Mac portal and connect DNS

Run the [Mac installer](../scripts/portal-macos.sh) as the logged-in host user from the configured checkout.

```sh
./scripts/portal-macos.sh
```

It first checks that the chosen Node.js can run the web process's launch command. On an older Node.js it stops before it changes anything and names the version it needs. Set `LUMA_NODE` to select another Node.js program. It stages Node, the portal assets and dependencies, builds the sign-in client if needed, generates `$base/cloudflared.yml` and installs separate web and tunnel LaunchAgents. The web process uses `$base/state` as `LUMA_PORTAL_DATA`. The installer checks the private socket before starting the tunnel. Rerun it after updates.

For example, the generated ingress for a Mac user named `operator` routes only your selected hostname. The installer generates the actual paths. No manual config edit is needed.

```yaml
ingress:
  - hostname: portal.example.org
    service: "unix:/Users/operator/Library/Application Support/LumaPortal/state/portal.sock"
    originRequest:
      httpHostHeader: portal.example.org
  - service: http_status:404
```

Verify the web process locally before adding DNS. This example uses HTTP **inside the Unix socket** and prints only a status code. Expect 200. The production API also checks the forwarded HTTPS scheme and Cloudflare client address. Keep the socket private.

```sh
curl -q --noproxy '*' -fsS --max-time 4 --unix-socket "$base/state/portal.sock" \
  -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 127.0.0.1' \
  -o /dev/null -w '%{http_code}\n' "http://${origin#https://}/api/session"
```

In the same Cloudflare account, add a [proxied CNAME](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/) for `portal` in the `example.org` zone, targeting `<tunnel-uuid>.cfargotunnel.com`. Use the actual subdomain, zone and UUID. Avoid wildcard routes. Confirm the exact HTTPS hostname works externally. Never cache authenticated API traffic.

### Run the portal manually on Linux

The Mac installer and monitor use macOS APIs. On Linux, prepare the same configured release with Node.js 26, npm and `cloudflared`. The official Node.js 26 builds for Linux need the `libatomic` runtime library. The library’s package is `libatomic1` on Debian and Ubuntu and `libatomic` on Fedora and RHEL. On Windows, use a Linux VM or a Linux environment such as WSL with all three programs running inside it. Use a private Linux filesystem and arrange for that environment to stay running. The Windows desktop app can host a coordinator. This repository provides no native Windows portal service.

1. Follow the origin and build steps above, skipping the Mac sandbox checks. Use a dedicated, unprivileged Linux user. Keep a private runtime copy of `site/`, the adjacent `web/` tree and `hub/universe-store.js` from the configured source, in the same layout. Install the matching dependencies on Linux and build the sign-in client there.
2. Choose a short private directory for `LUMA_PORTAL_DATA`. For an existing portal, [restore its state first](#move-hosts). Direct Google sign-in reads `$LUMA_PORTAL_DATA/google-client-id`. For Supabase, place the private configuration at `site/supabase.json` beside the running `server.js` in the runtime copy, outside Git. Keep both configuration and state out of `site/public/`.
3. Start one web process from the runtime copy. For example, with the state directory shown below, the socket is `$HOME/.local/share/luma-portal/state/portal.sock`.

```sh
umask 077
export LUMA_PORTAL_DATA="$HOME/.local/share/luma-portal/state"
node site/server.js
```

In a second shell, use the [local health check](#check-the-move) before connecting the tunnel. Use the same ingress example as on Mac with the **absolute Linux socket path**, exact hostname and matching `httpHostHeader`. Keep a separate, private tunnel config with the tunnel UUID and the absolute path to its credential. Start one [locally managed connector](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/tunnel-useful-commands/) after the cutover is authorized. Keep both processes running with a supervisor you manage. For a move, leave automatic restarts off until verification.

### Verify a fresh installation

1. Choose **Sign in** on the rebuilt coordinator. Confirm the matching code at your own HTTPS origin. Verify the computer appears in **Signed-in computers** without granting control.
2. Use **Pair this workspace** on that computer and confirm in your browser. Check that only authorized machines appear. Never paste an invitation into a chat or public log.
3. Send a harmless message. Sign in to the same account in a second browser. With the [default browser key](portal-accounts.md#require-a-browser-key), verify the Constellation stays locked until you select the saved key file. Standard links open after sign-in. Check the message and confirm an unrelated test account cannot see the Constellation.
4. Choose **Settings → Remove Constellation access for this account** on the test Constellation. Verify both browsers lose the link. Signing out alone ends only the current login.

## Trust, data and availability

New web pairings use a browser key by default. Existing links keep their settings. The browser keeps the extra key locally. A portal backup alone cannot unlock a protected link or restore a lost key. For standard links, the portal operator can decrypt access details and web chats.

The coordinator keeps your chats, notes and encrypted access details. The portal relays encrypted messages in memory. It sees network addresses, timing and message sizes, and keeps account, routing and access records plus operational keys. Older encrypted records stay on the portal until transfer is confirmed, the link expires or access is removed. Keep old state through migration.

**Trust still matters.** The portal supplies the code that opens messages in your browser. Protect that code and the deployment account. With your own domain, identity provider, relay and matching builds, pairing and workspace traffic go to your service. Your hosting, sign-in and AI providers may still process data.

The coordinator enforces permissions. Requests to a user's own machines may run immediately. Other accounts' machines need explicit grants and review. A linked browser can read eligible shared clips and request supervised Mac assistance with separate consent. Review [Constellation access](portal-accounts.md), [AI provider settings](ai.md) and what a [connected program](connector.md) may do before inviting users.

When using a tunnel, the portal host must stay awake and connected. The Mac LaunchAgents require a logged-in user. The optional [portal monitor](portal-monitor.md) checks stalled services. The [Mac login helper](mac-login.md) starts a separate desktop coordinator. A restart interrupts in-memory delivery queues and unused codes. Check History before retrying a timed-out request because an action may already have run.

| Resource | Limit |
| --- | --- |
| Website access cookie | Up to 8 hours, shorter if the database access token expires. Passport renews it on eligible portals. |
| Setup code and pending route | 5 minutes each, one-use code |
| Coordinator registration and linked web access | Until disconnected or revoked, up to 16 Constellation links per portal identity |
| In-flight requests | 24 per coordinator, 256 total |
| Request and reply | 32 KiB and 768 KiB after base64url encoding |
| Waits | Up to 38 seconds to send, up to 39 seconds to receive |

## Recovery and maintenance

- **Approving while signed in.** With direct Google sign-in, an owner who is already signed in and approves a [program connection](connector.md) again must sign out, sign in and open the link from Luma once more. This is a known limit.
- **Startup failures.** Inspect `web.log` and `tunnel.log` privately under the portal directory. The socket path must be shorter than 104 bytes. A failed install attempts rollback. Preserve any `build.pending` directory until you verify it contains no needed backup. If local checks pass but public access fails, check DNS, tunnel status, host headers and identity redirects.
- **Backups.** Protect the portal's `state/cookie.key`, `state/tasks.json`, any remaining legacy `state/transcripts/` and provider settings in a consistent encrypted backup. Store the tunnel credential separately. Back up coordinator data independently, with a backup from **Storage** in the app or a copy of the whole Luma folder while Luma is stopped. Exclude sockets, logs and staged builds.
- **Moving to a different computer?** Follow [Move hosts](#move-hosts) to preserve your hostname, sign-in and linked workspaces.
- **Revoke access.** The owner can revoke a workspace in **Constellation → People** on the coordinator. For a compromised portal key, retire the key and registry together, revoke registrations on coordinators and issue fresh invitations. Follow [account verification and rollback](portal-accounts.md#verify-and-roll-back) when changing sign-in methods.

For temporary Mac maintenance, stop the optional monitor first so it cannot restart a service. Run the following in the logged-in host session. Rerun the installer to bring the portal back. Withdraw the dedicated DNS record if retiring it.

```sh
domain="gui/$(id -u)"
launchctl bootout "$domain/io.kaikoh.luma.portal.tunnel"
launchctl bootout "$domain/io.kaikoh.luma.portal.web"
```

## Move hosts

To move `https://portal.example.org` from one computer to another, **keep the exact HTTPS hostname**. Schedule a short interruption. Existing clients can keep their origin, accounts and pairings when you preserve the portal’s keys, current registry and identity provider. Changing the hostname is a [separate migration](#clone-and-set-the-exact-origin).

**Leave the coordinator running and paired**, even if it shares the original computer. Its models, schedules and data stay there. Moving the portal alone won’t move those workloads. Keep ports 9043, 9044 and 9443 private.

### 1. Prepare the destination offline

- Stage the same configured Luma release, Google client or Supabase project, identity mappings and access policies. Check the configured origin and repository with `--check` above. Keep the destination portal, tunnel and any restart jobs stopped. Starting with empty state creates a different key.
- Choose the route in advance. **Reusing the dedicated tunnel** keeps its existing proxied CNAME. Securely provision the same tunnel credential on the new host. **Using a new tunnel** requires a replacement [Cloudflare CNAME target](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/) in the same Cloudflare account. Record the current target privately for rollback. Keep the account certificate on the admin machine.
- Save drafts, finish in-flight work and pause new requests. A portal restart loses queued deliveries and unused setup codes. Confirm that the new host has separate private storage and a working backup destination.

### 2. Stop the original host and transfer state

Stop the monitor first, then the tunnel, then the web service. Prevent automatic restarts, including after login or reboot. On a Mac with the installer above, run this as the logged-in portal user. `disable` persists across reboots. `bootout` unloads a running job.

```sh
(
  set -e
  domain="gui/$(id -u)"
  for role in monitor tunnel web
  do
    label="io.kaikoh.luma.portal.$role"
    target="$domain/$label"
    if [ -f "$HOME/Library/LaunchAgents/$label.plist" ]
    then
      launchctl disable "$target"
    fi
    if launchctl print "$target" >/dev/null 2>&1
    then
      launchctl bootout "$target"
    fi
  done
)
./scripts/portal-monitor-macos.sh status
```

Expect all three jobs to be unloaded. On Linux, stop and disable the equivalent jobs in your supervisor. In Cloudflare, verify **zero active connectors** for the old dedicated tunnel. Stop here if you cannot account for a connector. [Cloudflare replicas can route requests to either host](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-availability/), and separate portal processes do not share queues or registry updates.

Take one encrypted backup of the stopped portal. Restore into a fresh, private location on the destination. Verify the transfer locally without displaying file contents. Never merge two registries.

| What moves | Where to find it |
| --- | --- |
| Matching `cookie.key`, `tasks.json` and any legacy `transcripts/` | The portal’s `LUMA_PORTAL_DATA` directory. On Mac this is `~/Library/Application Support/LumaPortal/state/`. |
| Same provider configuration | On Mac, `supabase.json` or `google-client-id` in the parent `LumaPortal/` directory. On Linux use the [runtime locations above](#run-the-portal-manually-on-linux). |
| Dedicated tunnel credential | Transfer separately through a private channel. On Mac the installer expects `LumaPortal/tunnel.json`. Regenerate paths for the destination. |

Use owner-only directories and files (0700 and 0600). Exclude sockets, logs, transient builds and service definitions with host-specific paths. If an established portal’s key or registry is missing, stop and recover the matching backup before starting it.

### 3. Cut over the subdomain

Start **one** restored portal. On Mac run `./scripts/portal-macos.sh` from the configured checkout. It tests the web process locally and starts the tunnel too. On Linux start the [web process](#run-the-portal-manually-on-linux), verify its private socket and then start the connector. If reusing the tunnel, traffic can resume immediately. Leave DNS unchanged.

For a new tunnel, edit only the existing proxied `portal` CNAME for `example.org` to target `<new-tunnel-uuid>.cfargotunnel.com`. Leave the hostname, zone, other records and sign-in redirects unchanged. Verify that only the destination connector is active for this portal.

### Check the move

Use the **actual** hostname and socket path. The first command checks the local web process. The second checks the public route after cutover. These requests print only HTTP status codes, send no cookies and follow no redirects.

```sh
origin=https://portal.example.org
state="$HOME/Library/Application Support/LumaPortal/state"  # Mac
# On Linux instead set state="$HOME/.local/share/luma-portal/state"
curl -q --noproxy '*' --max-time 5 -sS -I -o /dev/null -w '%{http_code}\n' \
  --unix-socket "$state/portal.sock" -H 'X-Forwarded-Proto: https' "http://${origin#https://}/"
curl -q --max-time 10 -sS -I -o /dev/null -w '%{http_code}\n' "$origin/workspace"
```

Expect 200 from both. A public 200 alone cannot identify the serving host. Check the connector in Cloudflare and ask an existing user to sign in at the usual URL, open their linked Constellation and verify a familiar chat with its coordinator online. If access is missing, pause and investigate before creating fresh pairings. Check History for receipts before retrying any interrupted work. Re-enable monitoring on the destination only after verification.

### Roll back safely

Stop the destination monitor, connector and web process and prevent restarts. Confirm the connector is offline. **If the destination accepted traffic, bring its latest consistent state back to the original host first.** Restoring a stale registry can discard pairings or restore revoked access. If the latest state is uncertain, keep traffic paused and reconcile changes, including identity-provider grants, before reopening access.

On a previously disabled Mac, run `launchctl enable "gui/$(id -u)/io.kaikoh.luma.portal.web"` and the same command with the suffix `.tunnel` in place of `.web`. Rerun the installer with the original tunnel credential. On Linux restart the original web service and connector. Restore the previous CNAME target if you changed it. Repeat both health checks and the account check. If the Mac monitor was installed, enable `io.kaikoh.luma.portal.monitor` in the same domain and [reinstall the monitor](portal-monitor.md#install-and-inspect).

### Prompts for a machine assistant

Replace the example hostname. Keep credentials, backups, logs and account information outside the conversation. Give each prompt only to an assistant on the indicated machine.

**Original host**

```text
Read docs/self-hosting.md under Move hosts. Identify the portal services for https://portal.example.org and how they restart. Report only readiness and blockers. Wait for approval to begin downtime. Then stop and disable only the portal monitor, connector and web service in that order. Confirm they are stopped. Guide me through the encrypted backup and private transfer. Leave the coordinator, pairings, DNS and other services alone. Never print or send private data.
```

**Destination host**

```text
Prepare the same configured Luma portal release for https://portal.example.org using docs/self-hosting.md. Keep the portal and connector stopped. Guide me through restoring the matching private state, provider configuration and dedicated tunnel credential outside chat. Verify file presence, permissions and hostname without reading values aloud. Stop on missing or conflicting state. Report readiness only and wait for cutover approval.
```

**Operator at cutover or rollback**

```text
Follow Move hosts in docs/self-hosting.md for https://portal.example.org. Confirm the original services cannot restart, its connector is offline and the destination has the latest state. Ask me before starting the destination or editing DNS. Reuse the existing route when possible. Otherwise change only this subdomain’s proxied CNAME. Check one active connector and both HTTP status codes. Let me verify my existing Constellation and chat privately. If verification fails, pause and propose rollback. After approval, stop the destination first, carry back any new state, restore the original route and repeat the checks. Never expose credentials, logs or user content.
```

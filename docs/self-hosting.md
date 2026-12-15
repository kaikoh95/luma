# Self-host Luma on a Mac

**For private pairing only**, leave Luma sync off. Pair directly over trusted [Wi-Fi or Tailscale](install.md#connect-another-device). That path needs no public website, domain or portal account. Model providers and other services you enable can still use the network.

**For a web workspace on your own domain**, run the portal and a dedicated Cloudflare Tunnel on a Mac that stays online, awake and logged in. The [portal](../site/server.js) serves the website, verifies accounts and relays encrypted requests. A **coordinator** runs the models, enforces machine permissions and stores workspace data. It can run on the same Mac or a different computer.

```text
Browser → https://portal.example.org → Cloudflare Tunnel → private Unix socket → portal
Coordinator → outbound HTTPS to https://portal.example.org/api/tasks
```

**Never point the tunnel at the coordinator.** The private dashboard at `127.0.0.1:9043`, pairing listener on 9044 and optional Tailscale service on 9443 stay private. The tunnel connects to a [local Unix socket](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/). The portal has no local TCP port. Run only one instance per portal because delivery queues live in memory.

## Clone and set the exact origin

You need a DNS zone in Cloudflare, a dedicated hostname with working HTTPS, a GitHub repository you control for desktop builds, and either a Google OAuth web client or a Supabase project. Domain registration, hosting, email and model providers may cost money. The Mac installer uses Node.js 24, npm, Git, Python 3 and `cloudflared`.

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

[The script](../scripts/configure-portal.js) edits a fixed list of sources for the coordinator, client origin checks, website, authentication callbacks, Mac tunnel, health monitor, installer links, setup instructions and tests. **Avoid global find and replace.** The coordinator must retain the original address in its legacy registration check so a new build rejects credentials issued for the old portal. No accounts, profiles, credentials, services or DNS records change. Keep using the same checkout and shell below.

Use `--check` after building to verify the source settings and any generated sign-in client. Each build trusts one exact origin. There is no environment variable to switch a published app to another portal. For an upgrade, start with fresh upstream sources, reapply your configuration and review the diff again. To undo the edits, discard the throwaway checkout or restore just the listed files from the clean Git index and rebuild. Do not restore over unrelated work.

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

Run these checks in the configured checkout on the Mac. The browser test uses installed Chrome or Playwright Chromium, synthetic accounts and a loopback server. The sandbox test uses temporary files.

```sh
npm ci --ignore-scripts
npm ci --prefix site --include=dev --ignore-scripts
npm --prefix site run build
node scripts/configure-portal.js "$origin" --repository "$repository" --check
node scripts/sync-setup-prompt.js --check
node --test tests/configure-portal.test.js tests/cloud.test.js site/*.test.js
node tests/portal-account-ui.js
node tests/portal-privacy-ui.js
bash -n scripts/portal-macos.sh
./scripts/check-portal-macos.sh
```

### Build the coordinator and desktop clients

Build from these configured sources. **Upstream releases use the upstream portal.** A published app, cached installer or older private download can still point there. The portal can serve its own web workspace before you distribute any desktop installers.

- For a source coordinator, run `npm start` on the chosen machine and open the private URL it prints **on that computer only**. Keep the terminal open. Native Mac controls require the [Mac helpers](../mac/README.md).
- For a movable Mac app, install Xcode developer tools and a standalone Node 24 distribution with its license. Run `./mac/build.sh --bundle` and use `mac/bin/Luma.app`. Set `LUMA_NODE` to the standalone executable if necessary. Quit any other local coordinator before opening it.
- For Windows and Linux, use the [portable packaging guide](../scripts/package-coordinator.md). Rebuild both the Windows executable and its bundled coordinator. Mobile apps are coming soon. Use your own `/workspace` in a phone browser.

Before advertising downloads, publish only matching builds and [checksum manifests](../scripts/build-release.md) under the tag in `web/release.js` in your repository. The site also points to its latest desktop release. Replace old private installers and regenerate any setup handouts. Verify the package links, setup prompt, privacy notice and branding for your deployment. The configuration tool cannot check repository ownership or published files.

### Start the Mac portal and connect DNS

Run the [Mac installer](../scripts/portal-macos.sh) as the logged-in host user from the configured checkout.

```sh
./scripts/portal-macos.sh
```

It stages Node, the portal assets and dependencies, builds the sign-in client if needed, generates `$base/cloudflared.yml` and installs separate web and tunnel LaunchAgents. The web process uses `$base/state` as `LUMA_PORTAL_DATA`. The installer checks the private socket before starting the tunnel. Rerun it after updates.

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

### Verify a fresh installation

1. Choose **Sign in** on the rebuilt coordinator. Confirm the matching code at your own HTTPS origin. Verify the computer appears in **Signed-in computers** without granting control.
2. Use **Pair this workspace** on that computer and confirm in your browser. Check that only authorized machines appear. Never paste an invitation into a chat or public log.
3. Send a harmless message. Check it in a second browser signed into the same verified account, then verify an unrelated test account cannot see that pool. If the coordinator is offline, reconnect it before checking history.
4. Choose **Settings → Remove pool access for this account** on the test pool. Verify both browsers lose the link. Signing out alone ends only the current login.

## Trust, data and availability

The portal and identity provider must be trusted. The portal serves the browser code and can derive the workspace key at sign-in. It can observe routing, timing, traffic sizes and addresses. The coordinator keeps encrypted workspace access details and synchronized chat history. The portal retains account, routing and access-control metadata plus operational keys. Older encrypted workspace records on the portal remain until transfer is confirmed, the link is removed or it expires. Keep old state through migration. **Encrypted storage does not protect users from a malicious portal operator.**

The coordinator enforces permissions. Requests to a user's own machines may run immediately. Other accounts' machines need explicit grants and review. A linked browser can read eligible shared clips and request supervised Mac assistance with separate consent. Review [pool access](portal-accounts.md) and [AI provider settings](ai.md) before inviting users.

The portal requires an awake, signed-in Mac. The optional [portal monitor](portal-monitor.md) checks stalled services. The [Mac login helper](mac-login.md) starts a separate desktop coordinator. A restart interrupts in-memory delivery queues and unused codes. Check Activity before retrying a timed-out request because an action may already have run.

| Resource | Limit |
| --- | --- |
| Website session | Up to 8 hours, shorter if the database access token expires |
| Setup code and pending route | 5 minutes each, one-use code |
| Coordinator registration and linked web access | Until disconnected or revoked, up to 16 pool links per portal identity |
| In-flight requests | 24 per coordinator, 256 total |
| Request and reply | 32 KiB and 768 KiB after base64url encoding |
| Waits | Up to 38 seconds to send, up to 39 seconds to receive |

## Recovery and maintenance

- **Startup failures.** Inspect `web.log` and `tunnel.log` privately under the portal directory. The socket path must be shorter than 104 bytes. A failed install attempts rollback. Preserve any `build.pending` directory until you verify it contains no needed backup. If local checks pass but public access fails, check DNS, tunnel status, host headers and identity redirects.
- **Backups.** Protect the portal's `state/cookie.key`, `state/tasks.json`, any remaining legacy `state/transcripts/` and provider settings in a consistent encrypted backup. Store the tunnel credential separately. Back up coordinator data independently, including the `web-workspaces/` directory next to its data file. Exclude sockets, logs and staged builds.
- **Move hosts.** Stop both old services before the final backup. Restore matching state and provider settings with private directories and owner-only files. Keep the old host offline. Reconcile revocations after restoring an older backup.
- **Revoke access.** The owner can revoke a workspace in **Accounts** on the coordinator. For a compromised portal key, retire the key and registry together, revoke registrations on coordinators and issue fresh invitations. Follow [account verification and rollback](portal-accounts.md#verify-and-roll-back) when changing sign-in methods.

For maintenance, stop the optional monitor first so it cannot restart a service. Run the following in the logged-in host session. Rerun the installer to bring the portal back. Withdraw the dedicated DNS record if retiring it.

```sh
domain="gui/$(id -u)"
launchctl bootout "$domain/io.kaikoh.luma.portal.tunnel"
launchctl bootout "$domain/io.kaikoh.luma.portal.web"
```

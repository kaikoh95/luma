# Host Luma on Cloudflare

[Luma’s portal](https://luma.kaikoh.io) keeps the same URL. A Worker serves the portal and a Durable Object stores routing records in SQLite. No running tunnel or local web server is required. Your coordinator must run Luma 1.0.0 or later and be online for workspace access and tasks. Review [what the portal can access](self-hosting.md#trust-data-and-availability).

## Prepare your portal

1. Use Node.js 26. For your own domain, [configure the source and release repository](self-hosting.md#clone-and-set-the-exact-origin) and [build matching apps](self-hosting.md#build-the-coordinator-and-desktop-clients). Keep the same hostname and Supabase project when migrating.
2. Create or keep a **proxied DNS record** for the exact portal hostname in Cloudflare. Deployment adds a Worker route for every path on that host. An existing proxied tunnel record can stay. Keep the coordinator private.
3. [Configure Supabase](portal-accounts.md#configure-a-project) with [database access checks](portal-accounts.md#database-access-checks). Save [supabase.json](portal-accounts.md#select-the-methods-luma-offers) with `acl` enabled in a private directory outside Git. Require email confirmation for email signup.
4. From the repository root, replace both example values below. Confirm the account shown by Wrangler and the Worker name in [site/wrangler.json](../site/wrangler.json).

```sh
PRIVATE_DIR="$HOME/Library/Application Support/LumaPortal"
origin=https://portal.example.org
npm ci --ignore-scripts
npm ci --prefix site --include=dev --ignore-scripts
(cd site && ./node_modules/.bin/wrangler login)
(cd site && ./node_modules/.bin/wrangler whoami)
npm run check
```

## First deployment

Choose one path for a new Worker.

- **New portal** — run `node site/cloud/deploy.js bootstrap "$PRIVATE_DIR"` to generate a key and empty registry.
- **Move an existing portal** — finish pending work and transfer any legacy transcripts to coordinators. [Stop the old portal services](self-hosting.md#2-stop-the-original-host-and-transfer-state) and back up the private directory. Keep `state/cookie.key`, `state/tasks.json` and the empty `state/transcripts` directory together. Run `node site/cloud/deploy.js check "$PRIVATE_DIR"` for a dry run, then `node site/cloud/deploy.js migrate "$PRIVATE_DIR"`. If a binding exceeds the script’s 5,000-byte limit, stop and retain the full backup. Never truncate the registry.

Initialize SQLite with the first session request. Expect HTTP 200.

```sh
curl -q -fsS -o /dev/null -w '%{http_code}\n' "$origin/api/session"
```

Sign in, check the Constellation and verify a harmless task. Once confirmed, remove the one-time import and repeat the checks. Leave old portal services disabled.

```sh
(cd site && ./node_modules/.bin/wrangler secret delete PORTAL_SEED)
```

## Updates and recovery

The repository has no GitHub workflows. Run `npm run check`, then deploy from your own computer. Afterwards compare the live workspace with your build in a fresh browser, with the exact portal origin in `LUMA_PORTAL_ORIGIN`:

```sh
npm run --prefix site build:cloud
ORIGIN="$LUMA_PORTAL_ORIGIN" WORKSPACE_SHA="$(shasum -a 256 site/build/cloud/static/workspace.js | cut -d' ' -f1)" node scripts/check-live-portal.js
```

Run `node site/cloud/deploy.js update "$PRIVATE_DIR"` to deploy code while preserving live sign-in settings. To also apply a change to `supabase.json`, use `node site/cloud/deploy.js configure "$PRIVATE_DIR"`. Both commands keep `PORTAL_SECRET` and SQLite intact. Repeat the session and machine checks.

For rollback, redeploy compatible prior source with `update`. Before [returning to a local host](self-hosting.md#roll-back-safely), pause traffic and reconcile current grants and revocations. There is no automatic reverse migration. Remove the Worker route before restoring tunnel traffic. Check History before retrying interrupted tasks.

Watch [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Durable Object usage](https://developers.cloudflare.com/durable-objects/platform/pricing/) and Supabase quotas. Polling and screen sharing can exhaust free request allowances. Check compute and SQLite usage before inviting more users.

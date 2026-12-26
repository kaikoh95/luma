# A standalone database for Luma

Luma uses Supabase Auth and its own `luma` schema for the optional database pairing checks. You can install the schema using just this repository and a new Supabase project. The direct Google sign-in mode requires no database.

## Check an installation locally

Install Docker and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started). From the repository root, run these checks.

```sh
supabase start
docker exec -i supabase_db_luma-standalone psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/tests/installation.sql
supabase stop
```

The local configuration uses PostgreSQL 17 on port 57442 with Auth and Storage and no persistent account or pairing seeds. The checks verify policies, column privileges, constraints and triggers. These commands require no linked project. They do not deploy.

## Install on your own hosted project

1. [Set your portal origin](../docs/self-hosting.md#clone-and-set-the-exact-origin) before configuring redirects. Use your own domain and fork.
2. Create a dedicated Supabase project. From a fresh checkout, run the following commands with the new project's reference.

```sh
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push --linked --dry-run
```

3. Check the project and proposed migrations. They should match the SQL files in [migrations](migrations/) in order. For a fresh project, apply them once.

```sh
supabase db push --linked
```

4. [Expose the Luma schema and configure sign-in](../docs/portal-accounts.md#database-access-checks). The CLI has already applied the SQL in step 1 of that guide. Add `luma` to the Data API's exposed schemas and preserve existing entries. Use the exact callbacks for your portal domain. Give the portal the canonical HTTPS Supabase project URL and publishable key. Enable `acl` before linking a pool.
5. Ensure the project upload limit permits at least 25 MiB plus 28 bytes. The migrations create the private Universe bucket and its account policies.
6. [Verify a fresh installation](../docs/self-hosting.md#verify-a-fresh-installation) using your portal and coordinator.

Keep [config.toml](config.toml) for local development. Hosted Auth, SMTP and provider settings belong to your own project. Keep secrets out of Git. The portal expects a hosted Supabase URL even when you test the SQL locally.

## Invitations by email

Luma can mail an invitation to someone you want to use your machines. The portal asks the Edge Function [luma-invite](functions/luma-invite), which sends the mail through [Resend](https://resend.com) with fixed words and a link to your own portal. The migration `luma_invitation_mail` keeps one row for each mail, a hash of the sending account and the time, for a day. It limits an account to one mail each 30 seconds and 20 a day, and everyone together to 50 an hour. No address is stored.

| Secret | What it is |
| --- | --- |
| `RESEND_API_KEY` | Your Resend key, for a domain you have verified there. |
| `LUMA_INVITE_FROM` | The sender, such as `Luma <luma@example.com>`. |
| `LUMA_PORTAL` | Your portal's origin, such as `https://luma.example.com`. The mail's link goes there and nowhere else. |
| `LUMA_INVITE_KEY` | A long random text of your own. The portal sends it, so set the same value on the portal. |

Apply the migration, then set the secrets and deploy the function.

```sh
supabase secrets set RESEND_API_KEY=... LUMA_INVITE_FROM=... LUMA_PORTAL=https://luma.example.com LUMA_INVITE_KEY=...
supabase functions deploy luma-invite --no-verify-jwt
```

Set `LUMA_INVITE_KEY` on the portal too: for the Cloudflare Worker with `npx wrangler secret put LUMA_INVITE_KEY` in `site/`, for the Node portal in its environment. Without these settings Luma shows you the link to send yourself.

The portal vouches for who is invited and by whom: its operator could claim a false address.

## Upgrades

Keep the original migration identifiers, including the two 12-digit versions. Add changes in new files with `supabase migration new <name>`. Test against a fresh local database before reviewing a linked dry run.

If you applied the SQL files manually or your project contains other applications, compare the actual schema with the project's [migration history](https://supabase.com/docs/guides/deployment/database-migrations) before proceeding. Use the existing deployment process for shared projects. Do not replay the initial migrations against an installed schema.

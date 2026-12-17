# A standalone database for Luma

Luma uses Supabase Auth and its own `luma` schema for the optional database pairing checks. You can install the schema using just this repository and a new Supabase project. The direct Google sign-in mode requires no database.

## Check an installation locally

Install Docker and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started). From the repository root, run the same checks as the [database workflow](../.github/workflows/supabase.yml).

```sh
supabase start
docker exec -i supabase_db_luma-standalone psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/universe-storage.sql
docker exec -i supabase_db_luma-standalone psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres < supabase/tests/installation.sql
supabase stop
```

The local configuration uses PostgreSQL 17 on port 57442 with Auth and Storage and no persistent account or pairing seeds. The checks verify policies, column privileges, constraints and triggers. These commands require no linked project. The public workflow runs on a fresh GitHub-hosted runner for changes under `supabase/` and can also be started manually. It does not deploy.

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
5. Apply [the Universe Storage setup](universe-storage.sql) as the project database owner after Storage is available. The script can be reapplied. Ensure the project upload limit permits at least 25 MiB plus 28 bytes.
6. [Verify a fresh installation](../docs/self-hosting.md#verify-a-fresh-installation) using your portal and coordinator.

Keep [config.toml](config.toml) for local development. Hosted Auth, SMTP and provider settings belong to your own project. Keep secrets out of Git. The portal expects a hosted Supabase URL even when you test the SQL locally.

## Upgrades

Keep the original migration identifiers, including the two 12-digit versions. Add changes in new files with `supabase migration new <name>`. Test against a fresh local database before reviewing a linked dry run.

If you applied the SQL files manually or your project contains other applications, compare the actual schema with the project's [migration history](https://supabase.com/docs/guides/deployment/database-migrations) before proceeding. Use the existing deployment process for shared projects. Do not replay the initial migrations against an installed schema.

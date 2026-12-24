# Automation for a Luma fork

Each installation uses its own repository, domain, Cloudflare account and Supabase project. The repository contains the workflows. Production access stays with the operator.

## Automatic checks

Enable Actions on your fork. **Luma checks** runs on pull requests, on pushes to main and v1, and by manual dispatch. It installs locked dependencies, runs `npm run check`, builds the portal and bundles the Worker in dry-run mode. **Luma database** installs the database migrations in a fresh local database. It runs on pull requests and pushes to main that change `supabase/` or its workflow, and by manual dispatch. Neither check needs production credentials.

In this repository every job runs on the maintainer's own Mac, a self-hosted runner with the label `luma-runner`. A fork runs the same jobs on GitHub's machines. To use a runner of your own, change the `runs-on` lines. One Mac is enough. It needs Apple silicon, Xcode, the GitHub CLI and, for the database check, Docker. On a public repository, let only collaborators open pull requests: a pull request can run its own code on your runner.

## Optional portal deployment

1. Follow the [domain and repository setup](self-hosting.md#clone-and-set-the-exact-origin). Commit your reviewed source settings on main. Verify the repository URL points at your own fork.
2. Complete [Cloudflare setup](cloud-hosting.md) once, including Supabase, the proxied domain, initial Worker deployment and sign-in verification. Keep the Worker name consistent with site/wrangler.json. Use a dedicated account or verify you own the existing Worker before proceeding.
3. Protect main and restrict who can edit or merge workflows. Under **Settings → Environments**, create **portal-production**. Allow only the main branch, exclude tags and require a reviewer if you want approval before each deployment.
4. Under **Settings → Secrets and variables → Actions → Variables**, create the repository variable `LUMA_PORTAL_ORIGIN` with the exact HTTPS origin, without a trailing slash. This public value is also used by the desktop draft workflow.
5. Configure the environment variable `CLOUDFLARE_ACCOUNT_ID` and environment secret `CLOUDFLARE_API_TOKEN` inside **portal-production**. Create a dedicated deployment token limited to the intended account and zone with the Workers Scripts and Workers Routes access needed by Wrangler. Use a dedicated account for stronger isolation. Keep the local Wrangler login, database credentials, portal key, user data and signing keys outside Actions.
6. Set the repository variable `LUMA_DEPLOY_PORTAL` to `true` last. Run **Luma checks** manually on main. Subsequent main pushes deploy only after verification succeeds. Pull requests cannot select this deployment job. Only the deployment step receives the token. It checks for an existing deployment, updates code and assets and passes the expected script digest to a separate job. That job opens the live workspace in a fresh Chromium profile, checks the signed-out session and compares the loaded script with the build. Retry just the failed verification job to avoid redeploying. Check the session and a harmless paired operation in your own browser.

Deployment requires Cloudflare to report the new version receiving all traffic. If Cloudflare explicitly challenges the hosted browser, the run shows a warning and live verification remains inconclusive. Ordinary HTTP errors and mismatched scripts fail verification. To repeat the browser check independently, check out the deployed commit, install the locked dependencies and Chromium, and run the following with the configured portal origin.

```sh
npm run --prefix site build:cloud
ORIGIN="$LUMA_PORTAL_ORIGIN" WORKSPACE_SHA="$(shasum -a 256 site/build/cloud/static/workspace.js | cut -d' ' -f1)" node scripts/check-live-portal.js
```

Leave the switch unset for checks only. Disable it to pause future deployments. Revoke the token to remove access. An unsuccessful post-deploy check may mean code is already live. Check Worker version history and follow [recovery instructions](cloud-hosting.md#updates-and-recovery) before trying again.

Protect the code that runs in production. A maintainer who can change approved workflow steps or Worker code may be able to use their privileges. Review dependency changes and pin third-party actions. GitHub's [secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use) and [deployment protections](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) describe the trust boundary.

## Desktop and database releases

Build [locally](../scripts/build-release.md) or run **Build desktop release draft** from main. For automatic drafts, enable the workflow and set the repository variable `LUMA_AUTO_DESKTOP_DRAFT=true`. Pushes to main that touch desktop inputs trigger a version check. Portal-only changes skip it, except the shared installer icon. A new version must match across package.json, the Mac plist, the Windows project and web/release.js. Existing releases and drafts of that version skip the macOS build.

A configured fork can start with no releases. Subsequent builds require a verified stable installer set. Review and publish the draft manually. Set `LUMA_RETIRE_OLD_DOWNLOADS=true` on a fork to retire older stable desktop downloads after publication. The original repository enables this cleanup by default. Cleanup verifies the latest files and preserves tags and release notes.

Apply reviewed migrations to your own Supabase project following the [account setup](portal-accounts.md). The database check never deploys them. No upstream service credentials or private repositories are needed.

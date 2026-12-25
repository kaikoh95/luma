# Refresh the desktop release set

Use `scripts/build-release.py` on an Apple silicon Mac to replace the six desktop downloads and two checksum manifests under `releases/`. It never publishes, changes Git history or installs an app. Start from a trusted release. Local checksums verify consistency and cannot establish provenance.

| Manifest | Files |
| --- | --- |
| `SHA256SUMS` | `Luma-macOS-arm64.zip`, `Luma-Windows-x64.zip`, `Luma-Linux-x64.tar.gz`, `Luma-Linux-arm64.tar.gz` |
| `Luma-Extras-SHA256SUMS` | `Luma-macOS-arm64.dmg`, `Luma-App-Icons.zip` |

The release includes macOS, Windows and Linux desktop builds. The default Mac build is ad hoc signed, which suits a fork. Only [Developer ID builds](#developer-id-releases) submit installers to Apple.

Add `--self-signed` to sign with a certificate that this Mac makes once and keeps in `~/.luma/signing`, so macOS recognises each later release as the same app and keeps its permissions. It has no Apple notarization. Back that folder up: without it, a release cannot replace a self-signed one.

## Before you build

- Use a clean checkout of `main`, including staged and untracked files. Run the project tests first.
- Install Xcode, standalone Node.js 26 with npm and its license, and uv with Python 3.12. Set `LUMA_NODE` to select a specific Node binary if needed.
- Prepare the Windows x64 build under `windows/build/release/` with `Luma.exe`, `README.md` and the three notices. Ensure it is the intended app version. The packager checks its PE architecture and embedded icons.
- Leave the current release intact. Both manifests must match the existing downloads. Partial sets, altered downloads and unrelated files block replacement.

## First release of a fork

Configure the fork’s domain and repository first. For an initial local build, use `uv run --python 3.12 scripts/build-release.py --initial` with no `releases/` directory. This builds and verifies all outputs without a prior installer. Never use it to replace a missing or damaged release history.

## Commands

Inspect the current desktop set offline from the project root.

```sh
uv run --offline --python 3.12 scripts/build-release.py --verify-only
```

Build and verify a temporary candidate, then discard it without replacing downloads.

```sh
uv run --python 3.12 scripts/build-release.py --check-only
```

Build, verify and atomically replace the local set.

```sh
uv run --python 3.12 scripts/build-release.py
```

## Developer ID releases

Use the same Apple team for every public update. Install one valid [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) for that team with its private key in Keychain. Set up a matching [notarytool Keychain profile](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) once using the interactive prompts.

```sh
xcrun notarytool store-credentials "Luma releases"
```

When authorized to submit both Mac downloads to Apple, replace `TEAMID1234` with the 10-character team ID. Pass only the profile name. Keep passwords, private keys and certificates out of Git.

A Developer ID build keeps the key of the Luma data in the Mac’s Keychain. That data opens on another computer only by a move, or by a backup and its recovery key. See [known limits](../docs/install.md#known-limits).

```sh
uv run --python 3.12 scripts/build-release.py --developer-id TEAMID1234 --notary-profile "Luma releases"
```

**Adding `--check-only` still submits both Mac downloads to Apple** and discards the staged files afterward. Offline `--verify-only` rejects signing flags.

The builder signs the app and its helpers, checks compatibility with the previous signed release, and submits the ZIP. It staples the ticket to the app, rebuilds the ZIP and validates the extracted copy. It signs and submits the disk image separately, staples its ticket and updates the manifests. A failed step leaves the previous downloads in place. After the first Developer ID release, the builder refuses to replace it with an ad hoc build. The first switch from ad hoc signing may require fresh macOS permission grants.

## Verification and cleanup

Only one build runs at a time. The private workspace `tmp/luma-release-work/` holds an allowlisted Git snapshot of the main commit, the selected native inputs, subprocess temporary files and build products. The Mac build uses `mac/build.sh --bundle`. Windows and Linux use [the portable packager](package-coordinator.md). The branded download builder verifies the Mac signature, disk image and icons. Empty caches may require network access for dependencies and Node distributions.

The final checks cover both manifests, all six downloads, bounded archive members, private file and content markers, packaged runtime sources, Windows inputs and signed Mac app bytes. The builder also runs the installer smoke tests against the staged files before replacing any downloads. Offline verification checks the current hashes, archive structure, private markers and disk image. It allows the working tree to be newer. To repeat the installer smoke tests, run `python3 scripts/verify-installers.py releases` on the matching checkout.

The builder rechecks the checkout and previous release immediately before the atomic directory exchange. Use the same volume for `tmp/` and `releases/`. The previous set stays in place if verification or the exchange fails. A successful exchange removes the superseded set and exact duplicate portable packages under `tmp/pool-builds/`. Runtime and dependency caches remain available. The checkout's `mac/bin/` stays unchanged.

For the optional private install page, `scripts/stage-installers.sh` verifies both the Mac and Windows ZIPs before copying them into Luma’s `Installers` folder. It leaves other files untouched. Linux uses the public release downloads. Web access is managed separately in Accounts.

## GitHub downloads

After a stable release is published, the clean-up of older downloads verifies all eight files against both manifests before removing uploads from older stable releases. Git tags, release notes, drafts and prereleases stay intact.

Preview with `node scripts/release-retention.js`. The maintainer runs the clean-up after each release from a private workflow. If publication or cleanup was interrupted, verify the latest release first, then run it again.

## What the updater relies on

Luma on a Mac updates itself from the latest release. An installed app cannot be told of a change here, so keep all of it:

- A release tagged `vX.Y.Z` and marked as latest, with no draft or pre-release flag.
- The asset `Luma-macOS-arm64.dmg`, with `Luma.app` at its root.
- The same signing certificate and the bundle ID `local.luma.mac`.
- `/v1/start` on the local port, with `ready` and `fault`.
- Keychain items may be added. Never replace one, or the app of before cannot read its data after going back.

## Recover an interrupted build

The builder clears its generated files on exit, retaining only its ownership marker inside the fixed workspace and a separate `tmp/release.lock` file. Keep personal files out of this workspace. A forced shutdown can leave one partial build. Retry the same command to recover it. The builder takes the lock, verifies the marker against the checkout and directory, and checks for a surviving build process or mounted disk image before removing generated files.

If a previous process is still running, let it finish. If a temporary disk image is still mounted, confirm it belongs to the interrupted build and eject it before retrying. The builder refuses recovery for an invalid marker, unsafe permissions, linked workspace or unexpected top-level contents. Inspect the workspace manually in that case. Keep the lock and marker intact while any build is running.

Run `npm run check`.

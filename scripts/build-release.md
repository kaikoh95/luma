# Refresh the desktop release set

Use `scripts/build-release.py` on an Apple silicon Mac to replace the six desktop downloads and two checksum manifests under `releases/`. It never publishes, changes Git history or installs an app. Start from a trusted release. Local checksums verify consistency and cannot establish provenance.

| Manifest | Files |
| --- | --- |
| `SHA256SUMS` | `Luma-macOS-arm64.zip`, `Luma-Windows-x64.zip`, `Luma-Linux-x64.tar.gz`, `Luma-Linux-arm64.tar.gz` |
| `Luma-Extras-SHA256SUMS` | `Luma-macOS-arm64.dmg`, `Luma-App-Icons.zip` |

iOS and Android are coming soon. Their source projects and tests remain in the repository. The desktop build skips both projects and needs no mobile SDK.

## Before you build

- Use a clean checkout of `main`, including staged and untracked files. Run the project tests first.
- Install Xcode, standalone Node.js 24 with npm and its license, and uv with Python 3.12. Set `LUMA_NODE` to select a specific Node binary if needed.
- Prepare the Windows x64 build under `windows/build/release/` with `Luma.exe`, `README.md` and the three notices. Ensure it is the intended app version. The packager checks its PE architecture and embedded icons.
- Leave the current release intact. For migration the builder accepts the previous full set with the Android APK, iPhone source ZIP and unsigned IPA when both manifests match every download. It checks them again before replacement. The obsolete `Luma-AI-prompt.txt` is also recognized. Partial sets, altered downloads and unrelated files block replacement.

## Commands

From the project root, inspect an existing desktop-only set offline. For the first transition from a mobile-inclusive set, start with `--check-only`.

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

Only one build runs at a time. The private workspace `tmp/luma-release-work/` holds an allowlisted Git snapshot of the main commit, the selected native inputs, subprocess temporary files and build products. The Mac build uses `mac/build.sh --bundle`. Windows and Linux use [the portable packager](package-coordinator.md). The branded download builder verifies the Mac signature, disk image and icons. Empty caches may require network access for dependencies and Node distributions.

The final checks cover both manifests, all six downloads, bounded archive members, private file and content markers, packaged runtime sources, Windows inputs and signed Mac app bytes. The builder also runs the installer smoke tests against the staged files before replacing any downloads. Offline verification checks the current hashes, archive structure, private markers and disk image. It allows the working tree to be newer. To repeat the installer smoke tests, run `python3 scripts/verify-installers.py releases` on the matching checkout.

The builder rechecks the checkout and previous release immediately before the atomic directory exchange. Use the same volume for `tmp/` and `releases/`. The previous set stays in place if verification or the exchange fails. A successful exchange removes the superseded set and exact duplicate portable packages under `tmp/pool-builds/`. Runtime and dependency caches remain available. The checkout's `mac/bin/` stays unchanged.

For the optional private install page, `scripts/stage-installers.sh` verifies both the Mac and Windows ZIPs before copying them into Luma’s `Installers` folder. It leaves other files untouched. Linux uses the public release downloads. Web access is managed separately in Accounts.

## Recover an interrupted build

The builder clears its generated files on exit, retaining only its ownership marker inside the fixed workspace and a separate `tmp/release.lock` file. Keep personal files out of this workspace. A forced shutdown can leave one partial build. Retry the same command to recover it. The builder takes the lock, verifies the marker against the checkout and directory, and checks for a surviving build process or mounted disk image before removing generated files.

If a previous process is still running, let it finish. If a temporary disk image is still mounted, confirm it belongs to the interrupted build and eject it before retrying. The builder refuses recovery for an invalid marker, unsafe permissions, linked workspace or unexpected top-level contents. Inspect the workspace manually in that case. Keep the lock and marker intact while any build is running. Older randomly named staging directories are outside automatic cleanup.

Run the isolated packaging tests with `uv run --offline --python 3.12 tests/build-release.test.py`. They use synthetic inputs and disposable directories.

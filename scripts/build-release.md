# Refresh the local release set

Use `scripts/build-release.py` on an Apple silicon Mac to replace the fixed set of downloads under `releases/`. It never publishes, changes Git history or installs an app. The existing set must be trusted. Local checksum files verify consistency and cannot establish provenance.

## Before you build

- Use a clean checkout of `main`, including staged and untracked files. Run the project tests first.
- Install Xcode, standalone Node.js 24 with npm and its license, uv with Python 3.12, and the Android SDK with Build Tools 35.0.0 and Java. The script accepts `LUMA_NODE`, `ANDROID_HOME` or `ANDROID_SDK_ROOT`, `BUILD_TOOLS` and `JAVA_HOME`.
- Prepare the Windows x64 build under `windows/build/release/` with `Luma.exe`, `README.md` and the three notices. Ensure it is the intended app version. The packager checks its PE architecture and embedded icons.
- Prepare `android/build/Luma-debug.apk` for the version in `package.json`. The builder checks its signature, alignment, version, package name and launcher. A previous Android artifact or checksum is optional when replacing it.
- Keep the current iOS source ZIP and unsigned IPA in `releases/` with their valid `SHA256SUMS` entries. The builder reuses the pair when the source ZIP matches every committed iOS input. Otherwise it runs `ios/package-ipa.sh --release` inside the private snapshot for physical iPhones. It uses the iPhoneOS SDK with signing disabled. No phone, simulator or signing credentials are needed. Keep the source list in `ios/Tools/Package.py` current when adding files.
- The previous desktop downloads and extras must match both manifests. Any unexpected file blocks replacement except the obsolete `Luma-AI-prompt.txt`, which the new set drops.

## Commands

From the project root, inspect the current set offline with the following command.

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

The final checks cover both manifests, all nine downloads, bounded archive members, private file and content markers, packaged runtime sources, Windows inputs and Mac app bytes. The builder also runs the installer smoke tests against the staged files before replacing any downloads. Offline verification checks the current hashes, archive structure, private markers and disk image. It allows the working tree to be newer. To repeat the installer smoke tests, run `python3 scripts/verify-installers.py releases` on the matching checkout.

The builder rechecks the checkout and previous release immediately before the atomic directory exchange. Use the same volume for `tmp/` and `releases/`. The previous set stays in place if verification or the exchange fails. A successful exchange removes the superseded set and exact duplicate portable packages under `tmp/pool-builds/`. Runtime and dependency caches remain available. The checkout's `mac/bin/` stays unchanged.

## Recover an interrupted build

The builder clears its generated files on exit, retaining only its ownership marker inside the fixed workspace and a separate `tmp/release.lock` file. Keep personal files out of this workspace. A forced shutdown can leave one partial build. Retry the same command to recover it. The builder takes the lock, verifies the marker against the checkout and directory, and checks for a surviving build process or mounted disk image before removing generated files.

If a previous process is still running, let it finish. If a temporary disk image is still mounted, confirm it belongs to the interrupted build and eject it before retrying. The builder refuses recovery for an invalid marker, unsafe permissions, linked workspace or unexpected top-level contents. Inspect the workspace manually in that case. Keep the lock and marker intact while any build is running. Older randomly named staging directories are outside automatic cleanup.

Run the isolated packaging tests with `uv run --offline --python 3.12 tests/build-release.test.py`. They use synthetic inputs and disposable directories.

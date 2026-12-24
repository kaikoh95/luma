# Package the portable coordinator

Run these commands from the repository root on an Apple silicon Mac. Use Python 3.9 or newer with LZMA, curl, Node 26 or newer, and npm.

```sh
./windows/build-mac.sh --test
npm run check
python3 scripts/package-coordinator.py
```

Rerun just the Python command after a web or hub update. The script takes the Windows executable, README and three .NET notices from `windows/build/release`. It builds a fresh production dependency tree in an isolated directory, checks package notices and imports the staged server with the build machine’s Node. It verifies the target binaries’ architectures without executing them.

A Linux archive carries `luma-peer`, the helper behind the local door for agents, when its build is present. Run `linux/build.sh` on a Linux machine of each architecture and copy the result to `linux/bin/luma-peer-x64` and `linux/bin/luma-peer-arm64` in this checkout. Without a file that archive still builds, and Luma on that computer has no door for agents.

The first run downloads the [Node.js 26.13.0 archives](https://nodejs.org/en/download/archive/v26.13.0) to `tmp/pool-node`. The script checks every archive against pinned SHA-256 values on each run. When updating Node, verify its [signed release checksums](https://nodejs.org/dist/v26.13.0/SHASUMS256.txt.asc) and update the version and all three pins together.

The following files appear in `tmp/pool-builds` after all three packages are ready. The command prints SHA-256 values and leaves publishing to the release workflow.

| Archive | Start the coordinator |
| --- | --- |
| `Luma-Windows-x64.zip` | Extract the whole archive. Open `Luma.exe` and select **Start coordinator**. |
| `Luma-Linux-x64.tar.gz` | Extract, enter `Luma-Linux-x64` and run `./Luma.sh`. |
| `Luma-Linux-arm64.tar.gz` | Extract, enter `Luma-Linux-arm64` and run `./Luma.sh`. |

Before publishing, check the matching operating systems where available. Verify the dashboard opens, the coordinator appears in its machine pool, and a fresh profile can pair a test client. Keep the profile and any invitation links outside the release directory.

## Branded downloads

New Windows packages include `Luma.ico` for custom shortcuts. Windows Explorer also uses the seven icon sizes embedded in `Luma.exe`. New Linux packages include `Luma.png` for desktop launchers. Set the launcher command to the absolute path of `Luma.sh` and enable terminal mode.

To add a disk image and shortcut artwork to a release, download its Mac and Windows ZIPs and its trusted `SHA256SUMS` into one folder. On macOS with Xcode command line tools and uv, run the following with the input folder and a new output path.

```sh
uv run scripts/package-downloads.py tmp/pool-downloads tmp/installer-artifacts
cd tmp/installer-artifacts
shasum -a 256 -c Luma-Extras-SHA256SUMS
```

The script verifies both original downloads and compares the embedded icons with the checkout. It mounts only its own images in private temporary folders with Finder browsing disabled. It checks the finished image read-only, compares every app file and permission with the ZIP and verifies the existing app signature.

Publish the three new files together alongside the original downloads. Keep the release’s original `SHA256SUMS` intact.

| Additional asset | Purpose |
| --- | --- |
| `Luma-macOS-arm64.dmg` | Open the image, drag Luma to Applications, then eject the image. The existing development app retains its ad hoc signature and lacks Apple notarization. |
| `Luma-App-Icons.zip` | Includes the Mac and Windows icons plus the 512 px PNG used for Linux shortcuts. |
| `Luma-Extras-SHA256SUMS` | SHA-256 checksums of the disk image and icon pack. |

## Validate a full local release

On the Apple silicon build Mac run `python3 scripts/verify-installers.py <distribution-folder>` against the local build before publishing. Supply the folder containing both SHA-256 manifests, the Mac ZIP and DMG, Windows ZIP, both Linux archives and the app icon archive. Use Node 26.

The verifier checks archive contents, platform metadata, the Mac signature and the DMG checksum. It loads the staged coordinator code from each desktop archive using the Mac’s Node runtime with isolated data and fixture services. Only run it on trusted builds. The checksums are for comparing artifacts, and the script does not establish who published them. Test native behavior separately on each target OS.

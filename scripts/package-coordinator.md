# Package the portable coordinator

Run these commands from the repository root on an Apple silicon Mac. Use Python 3.9 or newer with LZMA, curl, Node 22.18 or newer, and npm.

```sh
./windows/build-mac.sh --test
node --test tests/portable.test.js
python3 scripts/package-coordinator.py
```

Rerun just the Python command after a web or hub update. The script takes the Windows executable, README and three .NET notices from `windows/build/release`. It builds a fresh production dependency tree in an isolated directory, checks package notices and imports the staged server with the build machine’s Node. It verifies the target binaries’ architectures without executing them.

The first run downloads the [Node.js 24.14.1 archives](https://nodejs.org/en/download/archive/v24.14.1) to `tmp/pool-node`. The script checks every archive against pinned SHA-256 values on each run. When updating Node, verify its [signed release checksums](https://nodejs.org/dist/v24.14.1/SHASUMS256.txt.asc) and update the version and all three pins together.

The following files appear in `tmp/pool-builds` after all three packages are ready. The command prints SHA-256 values and leaves publishing to the release workflow.

| Archive | Start the coordinator |
| --- | --- |
| `Luma-Windows-x64.zip` | Extract the whole archive. Open `Luma.exe` and select **Start coordinator**. |
| `Luma-Linux-x64.tar.gz` | Extract, enter `Luma-Linux-x64` and run `./Luma.sh`. |
| `Luma-Linux-arm64.tar.gz` | Extract, enter `Luma-Linux-arm64` and run `./Luma.sh`. |

Before publishing, check the matching operating systems where available. Verify the dashboard opens, the coordinator appears in its machine pool, and a fresh profile can pair a test client. Keep the profile and any invitation links outside the release directory.

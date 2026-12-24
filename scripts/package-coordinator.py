#!/usr/bin/env python3
"""Package the portable Luma coordinator with the locked production dependency tree."""

import concurrent.futures
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "tmp" / "pool-builds"
CACHE = ROOT / "tmp" / "pool-node"
NODE = "v26.13.0"
# From https://nodejs.org/dist/v26.13.0/SHASUMS256.txt
DIGESTS = {
    "win-x64": "dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a",
    "linux-x64": "d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997",
    "linux-arm64": "406fe3fbde1c054adff8b297c16fdb5af6659db327c1ac8acd46b56ef1af9a92",
}
# Where hub/connector-peer.js looks for the helper on Linux.
PEER = "coordinator/linux/bin/luma-peer"


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def download(target):
    name = f"node-{NODE}-{target}" + (".zip" if target == "win-x64" else ".tar.xz")
    path = CACHE / name
    if path.is_file() and not path.is_symlink() and digest(path) == DIGESTS[target]:
        return path
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        payload = Path(temp) / name
        subprocess.run([
            "curl", "-q", "--fail", "--silent", "--show-error", "--location", "--retry", "3",
            "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "300",
            "--output", str(payload), f"https://nodejs.org/dist/{NODE}/{name}",
        ], check=True)
        if digest(payload) != DIGESTS[target]:
            raise RuntimeError("Node archive SHA-256 mismatch for " + target)
        payload.replace(path)
    return path


def runtimes():
    CACHE.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        return dict(zip(DIGESTS, pool.map(download, DIGESTS)))


def windows_x64(data):
    if data[:2] != b"MZ":
        return False
    pe = int.from_bytes(data[60:64], "little")
    return data[pe:pe+6] == b"PE\0\0\x64\x86"


def runtime(target, archive):
    """Read only the release runtime and its notices. Never extract arbitrary archive paths."""
    prefix = f"node-{NODE}-{target}/"
    if target == "win-x64":
        with zipfile.ZipFile(archive) as source:
            binary = source.read(prefix + "node.exe")
            license_text = source.read(prefix + "LICENSE")
        valid = windows_x64(binary)
    else:
        with tarfile.open(archive, "r|xz") as source:
            members = {item.name: source.extractfile(item).read() for item in source
                       if item.isfile() and item.name in (prefix + "bin/node", prefix + "LICENSE")}
        binary = members[prefix + "bin/node"]
        license_text = members[prefix + "LICENSE"]
        arch = 62 if target == "linux-x64" else 183
        valid = binary[:6] == b"\x7fELF\x02\x01" and int.from_bytes(binary[18:20], "little") == arch
    if not valid or b"Copyright Node.js contributors" not in license_text:
        raise RuntimeError("Invalid Node runtime or missing license for " + target)
    return binary, license_text


def source(path):
    if not path.is_file() or path.is_symlink() or path.stat().st_size == 0:
        raise RuntimeError(f"Missing or invalid release file: {path.name}")
    return path.read_bytes()


def common(work):
    """Collect the portable JS, UI and locked, platform-neutral dependencies."""
    for name in ("package.json", "package-lock.json"):
        (work / name).write_bytes(source(ROOT / name))
    manifest = json.loads((work / "package.json").read_text())
    lock = json.loads((work / "package-lock.json").read_text())
    env = {k: v for k, v in os.environ.items() if k not in ("NODE_OPTIONS", "NODE_PATH")}
    subprocess.run(["npm", "ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit",
                    "--no-fund", "--bin-links=false"], cwd=work, env=env, check=True)
    modules = work / "node_modules"
    # Match the Mac and portal layouts. These are static browser modules,
    # with no platform-specific bindings or runtime package resolution.
    pdf = modules / "pdfjs-dist"
    full = pdf.rename(work / "pdfjs-dist")
    (pdf / "build").mkdir(parents=True)
    for filename in ("LICENSE", "build/pdf.min.mjs", "build/pdf.worker.min.mjs"):
        (pdf / filename).write_bytes(source(full / filename))
    for name, pkg in lock["packages"].items():
        if name and not pkg.get("dev") and not pkg.get("optional"):
            folder = work / name
            if not any(p.name.lower().startswith("license") and p.is_file() for p in folder.iterdir()):
                raise RuntimeError("Missing dependency license in " + name)
    files = {}
    for item in modules.rglob("*"):
        relative = item.relative_to(work)
        if item.is_symlink() or item.suffix.lower() in {".node", ".dll", ".exe", ".dylib", ".so"}:
            raise RuntimeError("Unexpected native module or link in " + str(relative))
        if item.is_file() and not any(p.startswith(".") or p == "coverage" for p in relative.parts):
            files[relative.as_posix()] = item.read_bytes()
    for pattern in ("hub/*.js", "hub/*.json", "web/*.js", "web/*.css", "web/*.html", "beam/*.js", "beam/*.css", "beam/*.html", "beam/manifest.json"):
        for item in ROOT.glob(pattern):
            files[item.relative_to(ROOT).as_posix()] = source(item)
    for name in ("web/inter.woff2", "web/orb.png", "web/favicon.png", "web/inter-LICENSE.txt", "web/lucide-LICENSE.txt"):
        files[name] = source(ROOT / name)
    for name in ("hub/server.js", "web/index.html", "web/peer.html", "web/install.html"):
        if name not in files:
            raise RuntimeError("Missing coordinator resource " + name)
    package = {key: manifest[key] for key in ("name", "version", "type", "private")}
    files["package.json"] = (json.dumps(package, indent=2) + "\n").encode()
    # Resolve the staged graph away from the checkout, so development dependencies
    # cannot accidentally mask a missing production dependency.
    for name, data in files.items():
        if not name.startswith("node_modules/"):
            path = work / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)
    subprocess.run(["node", "--input-type=module", "-e",
                    "import {start} from './hub/server.js'; if(typeof start!=='function') process.exit(1)"],
                   cwd=work, env=env, check=True)
    return {"coordinator/" + name: data for name, data in files.items()}


LINUX_LAUNCH = b"""#!/bin/sh
set -eu
umask 077
unset NODE_OPTIONS NODE_PATH
cd "$(dirname "$0")/coordinator"
# The bundled Node.js needs libatomic. Without it the system prints only the
# loader's error, so name the library and its packages. Only the library's
# name is matched, so the rest of the loader's wording does not matter. The
# braces also catch a shell's own report of a Node that a signal ended, so
# that failure still shows once.
case "$( { ./node --version; } 2>&1 )" in *libatomic.so.1*)
    echo "Luma needs the libatomic library. Install libatomic1 on Debian and Ubuntu or libatomic on Fedora and Red Hat, then start Luma again." >&2
    exit 1 ;;
esac
exec ./node --no-maglev-osr --disable-sigusr1 hub/server.js --open
"""

WINDOWS_GUIDE = r"""Luma for Windows x64

Extract the complete ZIP into a folder under your Windows account. Keep the
coordinator folder beside Luma.exe. This development build is unsigned.
If Windows blocks the app, stop and check the build with its publisher.

Open Luma.exe. Choose Start coordinator on the connection screen or in Settings
to host a dashboard on this PC. Windows opens the dashboard in your browser.
To use a different coordinator, choose Connect to coordinator and enter the
one-use invitation for your account.

Luma.exe includes its own icon. To customize a shortcut, choose Properties,
then Change Icon, and select Luma.ico from the extracted folder.

The app includes .NET and Node.js. No separate OpenSSL installation is required.
Your coordinator's private data lives in %LOCALAPPDATA%\Luma\Hub by default.
"""

LINUX_GUIDE = """Luma for Linux {architecture}

Use a desktop Linux distribution with glibc 2.28 or later, the libatomic
runtime library (package libatomic1 or libatomic) and xdg-open.
Extract the archive, open its folder in a terminal and run ./Luma.sh as your
usual user. The launcher uses the bundled Node.js runtime. You do not need to
install Node.js, npm or OpenSSL. Keep this terminal open while hosting.
Press Ctrl+C in that terminal to stop the coordinator.

For a desktop shortcut, point your launcher at the full path to Luma.sh,
enable terminal mode and choose the included Luma.png as the icon.

By default Luma saves its private data in $XDG_DATA_HOME/luma, or in
~/.local/share/luma when XDG_DATA_HOME is unset.
"""

PAIRING = """
Set up AI and permissions

Open Settings > Luma intelligence > Scan this computer on the coordinator.
Expand On this computer to check Codex, Claude, Gemini, Ollama, LM Studio
and llama.cpp. A detected app may have no usable model. Start a local
server if needed, then scan again. Check external connections and costs.
Choose a model and tools yourself. Review system permission prompts on
each device and allow only the features you need.

Add another device

1. Keep this computer awake and the coordinator running.
2. Connect your devices over trusted private Wi-Fi or Tailscale.
3. In the dashboard open Accounts, select the intended account, then choose
   Pair device and the reachable network address. Give each person a separate
   account. Enter the fresh invitation in the installed companion.
4. To connect a browser, use a separate browser invitation when available.

Keep the local dashboard address, pairing invitations and coordinator data
private. The coordinator uses a local certificate for native device pairing.
Keep the certificate and key together when backing up the data folder.

The Node.js license and notices are in coordinator/Node-LICENSE.txt.
Dependency notices are under coordinator/node_modules. Inter and Lucide notices
are under coordinator/web.
"""


def package_windows(files, target):
    release = ROOT / "windows/build/release"
    files["Luma.ico"] = source(ROOT / "windows/Luma.ico")
    for name in ("Luma.exe", "Desktop-LICENSE.txt", "Runtime-LICENSE.txt", "Third-party-notices.txt", "README.md"):
        files[name] = source(release / name)
    if not windows_x64(files["Luma.exe"]):
        raise RuntimeError("Expected a Windows x64 build of Luma.exe")
    files["Start Here.txt"] = (WINDOWS_GUIDE + PAIRING).replace("\n", "\r\n").encode()
    with zipfile.ZipFile(target, "w") as archive:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | (0o755 if name.endswith(".exe") else 0o644)) << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)


def linux_peer(architecture):
    """The helper that linux/build.sh made on a Linux machine of this architecture, or nothing.

    Without it the package still builds, and that computer has no door for agents.
    """
    path = ROOT / "linux/bin" / ("luma-peer-" + architecture)
    if not path.exists():
        return None
    data = source(path)
    machine = 62 if architecture == "x64" else 183
    if data[:6] != b"\x7fELF\x02\x01" or int.from_bytes(data[18:20], "little") != machine:
        raise RuntimeError("Expected a Linux " + architecture + " build of luma-peer")
    return data


def package_linux(files, target, architecture):
    root = "Luma-Linux-" + architecture
    peer = linux_peer(architecture)
    if peer:
        files[PEER] = peer
    files["Luma.sh"] = LINUX_LAUNCH
    files["Luma.png"] = source(ROOT / "site/public/icon-512.png")
    files["README.txt"] = (LINUX_GUIDE.format(architecture=architecture) + PAIRING).encode()
    with target.open("wb") as sink, gzip.GzipFile(filename="", fileobj=sink, mode="wb", mtime=0, compresslevel=6) as stream:
        with tarfile.open(mode="w|", fileobj=stream) as archive:
            for name, data in sorted(files.items()):
                info = tarfile.TarInfo(root + "/" + name)
                info.size = len(data)
                info.mode = 0o755 if name in {"Luma.sh", "coordinator/node", PEER} else 0o644
                archive.addfile(info, io.BytesIO(data))


def build(target, path, shared, stage):
    binary, notice = runtime(target, path)
    files = dict(shared)
    files["Luma-LICENSE.txt"] = source(ROOT / "LICENSE")
    files["coordinator/Node-LICENSE.txt"] = notice
    arch = target.split("-")[1]
    if target == "win-x64":
        output = stage / "Luma-Windows-x64.zip"
        files["coordinator/node.exe"] = binary
        package_windows(files, output)
    else:
        output = stage / f"Luma-Linux-{arch}.tar.gz"
        files["coordinator/node"] = binary
        package_linux(files, output, arch)
    print(digest(output), output.name, flush=True)
    return output


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    archives = runtimes()
    with tempfile.TemporaryDirectory(prefix="luma-deps-") as deps:
        shared = common(Path(deps))
    with tempfile.TemporaryDirectory(dir=OUTPUT) as stage:
        outputs = [build(target, source_path, shared, Path(stage)) for target, source_path in archives.items()]
        for output in outputs:
            output.replace(OUTPUT / output.name)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Refresh the fixed local Luma release set from a clean main checkout on Apple silicon."""
import argparse
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MAC = "Luma-macOS-arm64.zip"
WIN = "Luma-Windows-x64.zip"
PORTABLE = {WIN, "Luma-Linux-x64.tar.gz", "Luma-Linux-arm64.tar.gz"}
ANDROID = "Luma-Android-debug.apk"
IOS = {"Luma-iOS-source.zip", "Luma-iOS-unsigned.ipa"}
CORE = {MAC, ANDROID} | PORTABLE | IOS
EXTRA = {"Luma-App-Icons.zip", "Luma-macOS-arm64.dmg"}
MANIFESTS = {"SHA256SUMS": CORE, "Luma-Extras-SHA256SUMS": EXTRA}
WINDOWS_INPUTS = {"Luma.exe", "README.md", "Desktop-LICENSE.txt", "Runtime-LICENSE.txt", "Third-party-notices.txt"}
ASSETS = {"web/inter.woff2", "web/orb.png", "web/favicon.png", "web/inter-LICENSE.txt", "web/lucide-LICENSE.txt"}
SOURCES = ASSETS | {"package.json", "package-lock.json", "mac/build.sh", "mac/ProviderKey.swift",
                    "mac/Launcher/Info.plist", "hub/Intelligence.swift", "site/public/icon-512.png",
                    "windows/Luma.ico", "web/luma.icns", "scripts/package-coordinator.py", "scripts/package-downloads.py"}
RUNTIME = re.compile(r"(hub/[^/.][^/]*\.js|web/[^/.][^/]*\.(js|css|html))")
PRIVATE = re.compile(r"(^|/)(\.git|\.ds_store|__macosx|\.env(?:\.[^/]*)?|\.npmrc|\.netrc|xcuserdata|secrets|attachments|"
                     r"(?:luma|profile|supabase|tunnel|credentials)\.json)(/|$)|\.(pem|pfx|key|p12|mobileprovision|keystore|jks)$")
MIB = 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def normal(path, limit=256 * MIB):
    require(not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= limit,
            "Missing, empty, linked or oversized file: " + path.name)
    return path


def directory(path):
    require(not path.is_symlink() and path.is_dir(), "Expected a real directory: " + path.name)
    return path


def digest(path):
    with normal(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def checksums(folder, allow_legacy=False, rebuilding=False):
    files = {p.name for p in directory(folder).iterdir()}
    if allow_legacy and "Luma-AI-prompt.txt" in files:
        normal(folder / "Luma-AI-prompt.txt", MIB)
        files.remove("Luma-AI-prompt.txt")
    expected = CORE | EXTRA | MANIFESTS.keys()
    require(files == expected or (rebuilding and files == expected - {ANDROID}), "Expected exactly the fixed release files")
    result = {}
    for manifest, names in MANIFESTS.items():
        lines = normal(folder / manifest, 2048).read_text("ascii").splitlines()
        entries = {}
        for line in lines:
            match = re.fullmatch(r"([a-f0-9]{64})  ([A-Za-z0-9.-]+)", line)
            require(match and match[2] in names and match[2] not in entries, "Invalid or duplicate checksum entry")
            entries[match[2]] = match[1]
        require(entries.keys() == names or (rebuilding and entries.keys() == names - {ANDROID}),
                "Unexpected checksums in " + manifest)
        for name in names & files:
            result[name] = digest(folder / name)
            if not (rebuilding and name == ANDROID):
                require(result[name] == entries[name], "Checksum mismatch: " + name)
    return result


def write_core(folder):
    (folder / "SHA256SUMS").write_text("".join(f"{digest(folder / n)}  {n}\n" for n in sorted(CORE)), "ascii")


def command(argv, cwd, timeout=60, capture=False):
    # Do not pass profile settings, login tokens or runtime injection options to builds.
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "DEVELOPER_DIR",
                                     "LUMA_NODE", "UV_CACHE_DIR", "JAVA_HOME") if k in os.environ}
    studio = Path("/Applications/Android Studio.app/Contents/jbr/Contents/Home")
    if "JAVA_HOME" not in env and (studio / "bin/java").is_file():
        env["JAVA_HOME"] = str(studio)
    env.update(COPYFILE_DISABLE="1", GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0",
               npm_config_userconfig=os.devnull, UV_NO_CONFIG="1")
    proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE if capture else None, start_new_session=True)
    try:
        out, _ = proc.communicate(timeout=timeout)
    except BaseException:
        # Give a mounted installer build a chance to detach in its finally block.
        for sig, wait in ((signal.SIGINT, 15), (signal.SIGKILL, 5)):
            try:
                os.killpg(proc.pid, sig)
                proc.wait(wait)
                break
            except ProcessLookupError:
                break
            except subprocess.TimeoutExpired:
                continue
        raise
    require(proc.returncode == 0, "Build command failed: " + str(argv[0]))
    return out


def git(*args):
    return command(["git", *args], ROOT, capture=True)


def head():
    require(Path(os.fsdecode(git("rev-parse", "--show-toplevel").strip())).resolve() == ROOT,
            "Expected the project checkout")
    require(git("symbolic-ref", "--short", "HEAD").strip() == b"main", "Build only from main")
    require(not git("status", "--porcelain=v1", "-z", "--untracked-files=all"),
            "Commit or remove staged, modified and untracked source files first")
    return git("rev-parse", "--verify", "HEAD").strip().decode("ascii")


def snapshot(work, commit):
    # Only committed build inputs can enter the snapshot, including when a
    # checkout contains ignored profiles or local Swift / JS overrides.
    paths = git("ls-tree", "-r", "-z", "--name-only", commit).decode("utf8").split("\0")
    runtime = ASSETS | {p for p in paths if RUNTIME.fullmatch(p)}
    selected = SOURCES | runtime | {p for p in paths if re.fullmatch(r"mac/(Action|Launcher)/[^/.][^/]*\.swift", p)}
    source = work / "source"
    source.mkdir()
    archive = work / "source.tar"
    command(["git", "archive", "--format=tar", "-o", archive, commit, "--", *sorted(selected)], ROOT)
    with tarfile.open(normal(archive, 64 * MIB)) as bundle:
        for member in bundle:
            if member.isdir():
                continue
            require(member.isfile() and member.name in selected and 0 < member.size <= 16*MIB,
                    "Unexpected source archive member")
            selected.remove(member.name)
            target = source / member.name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(bundle.extractfile(member).read())
    require(not selected, "Missing required tracked build inputs")
    windows = source / "windows/build/release"
    windows.mkdir(parents=True)
    for name in WINDOWS_INPUTS:
        shutil.copyfile(normal(ROOT / "windows/build/release" / name), windows / name)
    cache = ROOT / "tmp/pool-node"
    cache.mkdir(exist_ok=True)
    (source / "tmp").mkdir()
    (source / "tmp/pool-node").symlink_to(directory(cache), target_is_directory=True)
    return source, runtime


def required(name):
    if name == MAC:
        return "Luma.app/Contents/Resources/", {"Luma.app/Contents/MacOS/Luma", "Luma.app/Contents/Info.plist"}
    if name == WIN:
        return "coordinator/", WINDOWS_INPUTS | {"Luma.ico", "Start Here.txt"}
    if name in PORTABLE:
        prefix = name.removesuffix(".tar.gz") + "/"
        return prefix + "coordinator/", {prefix + n for n in ("Luma.sh", "README.txt", "Luma.png")}
    return "", {"Luma-Android-debug.apk": {"AndroidManifest.xml", "classes.dex"},
                "Luma-iOS-source.zip": {"ios/Luma.xcodeproj/project.pbxproj", "ios/Luma/LumaApp.swift"},
                "Luma-iOS-unsigned.ipa": {"Payload/Luma.app/Luma", "Payload/Luma.app/PlugIns/LumaQuick.appex/LumaQuick"},
                "Luma-App-Icons.zip": {"Luma.icns", "Luma.ico", "Luma.png"}}[name]


def verify_archive(path, source=None, runtime=()):
    prefix, needed = required(path.name)
    compare, seen = {}, set()
    if prefix:
        needed |= {prefix + n for n in ("hub/server.js", "web/index.html", "Node-LICENSE.txt", "package.json",
                                        "node.exe" if path.name == WIN else "node")}
        if source:
            compare = {prefix + n: digest(source / n) for n in runtime}
            if path.name == WIN:
                compare.update({n: digest(source / "windows/build/release" / n) for n in WINDOWS_INPUTS})
            if path.name == MAC:
                base = source / "mac/bin"
                for item in (base / "Luma.app").rglob("*"):
                    require(not item.is_symlink(), "Unexpected link in Mac build")
                    if item.is_file():
                        relative, value = item.relative_to(base).as_posix(), digest(item)
                        require(compare.setdefault(relative, value) == value, "Stale Mac asset: " + relative)
    markers = [os.fsencode(Path.home()) + b"/", b"GOCSPX-", b"sb_secret_", b"sb_publishable_"]
    markers.extend(b"-----BEGIN " + kind + b"PRIVATE KEY-----"
                   for kind in (b"", b"RSA ", b"OPENSSH ", b"EC ", b"ENCRYPTED ", b"DSA "))
    size = 0

    def check(name, length, stream):
        nonlocal size
        key, member = name.casefold(), PurePosixPath(name)
        require(key not in seen and len(seen) < 4096 and str(member) == name and not member.is_absolute()
                and ".." not in member.parts and "\\" not in name and ":" not in name and not PRIVATE.search(key),
                "Unexpected, duplicate or private path in " + path.name)
        seen.add(key)
        size += length
        require(length <= 160*MIB and size <= 384*MIB, "Archive exceeds release size bounds")
        if stream is None:
            return
        needed.discard(name)
        if source and prefix and (name.startswith((prefix + "web/", prefix + "hub/")) or path.name == MAC):
            require(name in compare, "Unexpected packaged source in " + path.name)
        sha, last = hashlib.sha256(), b""
        with stream:
            while chunk := stream.read(MIB):
                sha.update(chunk)
                window = last + chunk
                require(not any(s in window for s in markers), "Possible private data in " + path.name)
                last = window[-512:]
        if name in compare:
            require(compare.pop(name) == sha.hexdigest(), "Stale packaged file: " + name)

    if path.suffix == ".gz":
        with tarfile.open(path, "r|gz") as archive:
            for item in archive:
                require(item.isfile() and not item.mode & 0o7000, "Unexpected tar member")
                check(item.name, item.size, archive.extractfile(item))
    else:
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                mode = item.external_attr >> 16
                require(stat.S_IFMT(mode) in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG)
                        and not mode & 0o7000, "Unexpected ZIP member")
                check(item.filename.rstrip("/"), item.file_size, None if item.is_dir() else archive.open(item))
    require(not needed and not compare, "Missing release contents in " + path.name)


def verify(folder, source=None, runtime=(), old=False):
    hashes = checksums(folder, allow_legacy=old)
    for name in sorted(CORE | {"Luma-App-Icons.zip"}):
        verify_archive(folder / name, source, runtime)
        print("Verified", name, flush=True)
    command(["/usr/bin/hdiutil", "verify", "-quiet", folder / "Luma-macOS-arm64.dmg"], ROOT, timeout=180)
    return hashes


def check_android(apk, source):
    version = json.loads((source / "package.json").read_text())["version"]
    sdk = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or Path.home() / "Library/Android/sdk")
    tools = sdk / "build-tools" / (os.environ.get("BUILD_TOOLS") or "35.0.0")
    command([tools / "zipalign", "-c", "4", apk], source)
    command([tools / "apksigner", "verify", apk], source)
    info = command([tools / "aapt2", "dump", "badging", apk], source, capture=True).decode("utf8")
    require(info.startswith("package: name='app.luma' ") and f"versionName='{version}'" in info.splitlines()[0]
            and "launchable-activity: name='app.luma.MainActivity'" in info, "Check Android package, version and launcher")


def build(work, current, hashes, commit):
    source, runtime = snapshot(work, commit)
    stage = work / "release"
    stage.mkdir()
    shutil.copyfile(normal(ROOT / "android/build/Luma-debug.apk"), stage / ANDROID)
    check_android(stage / ANDROID, source)
    for name in IOS:
        shutil.copyfile(current / name, stage / name)
        require(digest(stage / name) == hashes[name], "Mobile input changed: " + name)
    command(["/bin/bash", "mac/build.sh", "--bundle"], source, timeout=900)
    command(["/usr/bin/zip", "-Xqry", stage / MAC, "Luma.app"], source / "mac/bin", timeout=180)
    command(["uv", "run", "--python", "3.12", "scripts/package-coordinator.py"], source, timeout=1200)
    for name in PORTABLE:
        normal(source / "tmp/pool-builds" / name).replace(stage / name)
    write_core(stage)
    extras = work / "extras"
    command(["uv", "run", "--python", "3.12", "scripts/package-downloads.py", stage, extras], source, timeout=900)
    for name in EXTRA | {"Luma-Extras-SHA256SUMS"}:
        normal(extras / name).replace(stage / name)
    staged = verify(stage, source, runtime)
    require(all(hashes[n] == staged[n] for n in IOS), "iOS package changed during build")
    return stage, staged


def swap(stage, current):
    # Darwin's RENAME_SWAP atomically exchanges directories on one volume.
    # Failure leaves the known-good set in place. The old set becomes scratch.
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    if rename(os.fsencode(stage), os.fsencode(current), 0x00000002):
        raise OSError(ctypes.get_errno(), "Atomic release swap failed")


def clean_duplicates(folder, old, new):
    if folder.is_symlink() or not folder.is_dir():
        return
    for name in PORTABLE:
        path = folder / name
        if (not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= 256*MIB
                and digest(path) in (old[name], new[name])):
            path.unlink()
    if not any(folder.iterdir()):
        folder.rmdir()


def refresh(check_only=False):
    current, temp = ROOT / "releases", ROOT / "tmp"
    temp.mkdir(exist_ok=True)
    fd = os.open(directory(temp) / "release.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "rb+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another release build is already running") from None
        commit = head()
        old = checksums(current, allow_legacy=True, rebuilding=True)
        with tempfile.TemporaryDirectory(dir=temp, prefix="luma-release-") as scratch:
            stage, new = build(Path(scratch), current, old, commit)
            require(head() == commit and checksums(current, allow_legacy=True, rebuilding=True) == old,
                    "The checkout or current releases changed during packaging")
            if check_only:
                print("Staged build verified. Keeping existing releases.")
                return
            swap(stage, current)
        try:
            clean_duplicates(temp / "pool-builds", old, new)
        except OSError:
            print("Release installed. Could not clean older staging duplicates.", file=sys.stderr)
        print("Verified and replaced local releases for", commit)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--verify-only", action="store_true", help="Check existing downloads without building")
    group.add_argument("--check-only", action="store_true", help="Build and verify, then discard staging")
    args = parser.parse_args()
    require(sys.platform == "darwin" and platform.machine() == "arm64", "Use an Apple silicon Mac")
    if args.verify_only:
        verify(ROOT / "releases", old=True)
    else:
        refresh(args.check_only)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        main()
    except (ValueError, OSError, subprocess.TimeoutExpired, KeyboardInterrupt) as error:
        sys.exit("Release stopped. " + (str(error) or "Interrupted"))

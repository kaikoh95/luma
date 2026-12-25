#!/usr/bin/env python3
"""Refresh the fixed local Luma release set from a clean main checkout on Apple silicon."""
import argparse
from contextlib import contextmanager
from contextvars import ContextVar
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
from typing import NamedTuple
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MAC = "Luma-macOS-arm64.zip"
DMG = "Luma-macOS-arm64.dmg"
WIN = "Luma-Windows-x64.zip"
PORTABLE = {WIN, "Luma-Linux-x64.tar.gz", "Luma-Linux-arm64.tar.gz"}
CORE = {MAC} | PORTABLE
# Only an intact prior managed release may retire these files on exchange.
EXTRA = {"Luma-App-Icons.zip", DMG}
MANIFESTS = {"SHA256SUMS": CORE, "Luma-Extras-SHA256SUMS": EXTRA}
WINDOWS_INPUTS = {"Luma.exe", "README.md", "Desktop-LICENSE.txt", "Runtime-LICENSE.txt", "Third-party-notices.txt"}
LINUX_PEERS = ("luma-peer-x64", "luma-peer-arm64")
ASSETS = {"web/inter.woff2", "web/orb.png", "web/favicon.png", "web/inter-LICENSE.txt", "web/lucide-LICENSE.txt"}
SOURCES = ASSETS | {"LICENSE", "package.json", "package-lock.json", "mac/build.sh", "mac/self-update.sh", "mac/signing.py", "mac/ProviderKey.swift",
                    "mac/Transcribe.swift", "mac/VirtualMonitor.h", "mac/VirtualMonitor.m",
                    "scripts/verify-installers.py",
                    "mac/Launcher/Info.plist", "mac/Launcher/Luma.entitlements",
                    "mac/Launcher/Node.entitlements", "mac/Peer/peer.c",
                    "hub/Intelligence.swift", "site/public/icon-512.png",
                    "windows/Luma.ico", "web/luma.icns", "scripts/package-coordinator.py", "scripts/package-downloads.py"}
RUNTIME = re.compile(r"(hub/[^/.][^/]*\.(js|json)|web/[^/.][^/]*\.(js|css|html))")
PRIVATE = re.compile(r"(^|/)(\.git|\.ds_store|__macosx|\.env(?:\.[^/]*)?|\.npmrc|\.netrc|xcuserdata|secrets|attachments|"
                     r"(?:luma|profile|supabase|tunnel|credentials)\.json)(/|$)|\.(pem|pfx|key|p12|mobileprovision|keystore|jks)$")
MIB = 1024 * 1024
WORK = "luma-release-work"
MARKER = ".luma-release-owner"
ACTIVE = ContextVar("active_release", default=None)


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


def checksums(folder, allow_legacy=False):
    files = {p.name for p in directory(folder).iterdir()}
    result = {}
    prompt = "Luma-AI-prompt.txt"
    if allow_legacy and prompt in files:
        result[prompt] = digest(normal(folder / prompt, MIB))
        files.remove(prompt)
    expected = CORE | EXTRA | MANIFESTS.keys()
    require(files == expected, "Expected exactly the fixed release files")
    for manifest, names in MANIFESTS.items():
        lines = normal(folder / manifest, 2048).read_text("ascii").splitlines()
        entries = {}
        for line in lines:
            match = re.fullmatch(r"([a-f0-9]{64})  ([A-Za-z0-9.-]+)", line)
            require(match and match[2] in names and match[2] not in entries, "Invalid or duplicate checksum entry")
            entries[match[2]] = match[1]
        require(entries.keys() == names, "Unexpected checksums in " + manifest)
        for name, value in entries.items():
            result[name] = digest(folder / name)
            require(result[name] == value, "Checksum mismatch: " + name)
    return result


def write_manifest(folder, manifest):
    entries = sorted(MANIFESTS[manifest])
    (folder / manifest).write_text("".join(f"{digest(folder / n)}  {n}\n" for n in entries), "ascii")


def owner_stamp(work):
    info = work.lstat()
    require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and
            info.st_uid == os.geteuid() and info.st_dev == work.parent.stat().st_dev and not work.is_mount(),
            "Unsafe release workspace. Check its ownership, permissions and mount status")
    return f"Luma release v1 {ROOT.stat().st_ino} {info.st_dev} {info.st_ino}\n".encode("ascii")


def ensure_idle(group):
    try:
        os.killpg(group, 0)  # Existence check only. Never signal an earlier build.
    except ProcessLookupError:
        return
    raise ValueError("An earlier release process is still active")


def check_tree(folder):
    # Stop before descending into any disk images left by the DMG packager.
    require(not folder.is_mount(), "Eject the release disk image before retrying")
    with os.scandir(folder) as contents:
        for item in contents:
            if item.is_dir(follow_symlinks=False):
                check_tree(Path(item.path))


def clear_work(work):
    # Check the entire ownership boundary before deleting anything. A marker
    # copied from another checkout or directory does not authorize recovery.
    require(work == ROOT / "tmp" / WORK, "Unexpected release workspace")
    stamp = owner_stamp(work)
    marker = work / MARKER
    require(marker.exists() and not marker.is_symlink(), "Missing release workspace marker")
    info = marker.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and
            stat.S_IMODE(info.st_mode) == 0o600 and info.st_size == len(stamp) and marker.read_bytes() == stamp,
            "Invalid release workspace marker")
    entries = sorted(entry for entry in work.iterdir() if entry != marker)
    for entry in entries:
        data = entry.lstat()
        folder = entry.name in {"source", "release", "extras", "temp"}
        regular = entry.name in {"source.tar", ".child"}
        require(data.st_uid == os.geteuid() and
                ((folder and stat.S_ISDIR(data.st_mode)) or (regular and stat.S_ISREG(data.st_mode))),
                "Unexpected release workspace contents. Inspect before retrying")
        if entry.name == ".child":
            raw = normal(entry, 16).read_bytes()
            require(re.fullmatch(rb"[1-9][0-9]{0,8}", raw), "Invalid release process marker")
            ensure_idle(int(raw))
        if folder:
            check_tree(entry)
    require(shutil.rmtree.avoids_symlink_attacks, "Release cleanup requires safe directory removal")
    for entry in entries:
        if entry.is_dir():
            shutil.rmtree(entry)
        else:
            entry.unlink()


@contextmanager
def workspace(lock):
    work = ROOT / "tmp" / WORK
    try:
        work.mkdir(mode=0o700)
    except FileExistsError:
        clear_work(work)
    else:
        stamp = owner_stamp(work)
        fd = os.open(work / MARKER, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as marker:
            marker.write(stamp)
    (work / "temp").mkdir(mode=0o700)
    state = ACTIVE.set((work, lock.fileno()))
    try:
        yield work
    finally:
        ACTIVE.reset(state)
        clear_work(work)


def command(argv, cwd, timeout=60, capture=False):
    # Do not pass profile settings, login tokens or runtime injection options to builds.
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "DEVELOPER_DIR",
                                     "LUMA_NODE", "UV_CACHE_DIR") if k in os.environ}
    env.update(COPYFILE_DISABLE="1", GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0",
               npm_config_userconfig=os.devnull, UV_NO_CONFIG="1")
    active = ACTIVE.get()
    if active:
        work, lock_fd = active
        env["TMPDIR"] = str(work / "temp")
    proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                            pass_fds=(lock_fd,) if active else (),
                            stdout=subprocess.PIPE if capture else None, start_new_session=True)
    try:
        if active:
            # The child holds the same advisory lock if the builder dies.
            # Its process group covers longer-lived grandchildren as well.
            (work / ".child").write_text(str(proc.pid), encoding="ascii")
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
    if active:
        ensure_idle(proc.pid)
        (work / ".child").unlink()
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
    require(not any(re.search(r"(^|/)(?:usage\.md(?:\..*)?|usage\.py|[^/]*costs?\.md)$", p, re.I)
                    or PRIVATE.search(p.lower()) and p != ".env.example" for p in paths),
            "Remove local accounting and private files from Git before building")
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
    # The Linux helper is built on a Linux machine. A package without it still builds.
    for name in LINUX_PEERS:
        if (ROOT / "linux/bin" / name).exists():
            (source / "linux/bin").mkdir(parents=True, exist_ok=True)
            shutil.copyfile(normal(ROOT / "linux/bin" / name), source / "linux/bin" / name)
    return source, runtime


def package_coordinator(source):
    # Keep incomplete downloads in the owned tree. Share only the named,
    # verified Node distributions with the persistent dependency cache.
    cache = ROOT / "tmp/pool-node"
    cache.mkdir(exist_ok=True)
    directory(cache)
    local = source / "tmp/pool-node"
    local.mkdir(parents=True)
    recipe = (source / "scripts/package-coordinator.py").read_text("utf8")
    version = re.search(r'^NODE = "(v\d+\.\d+\.\d+)"$', recipe, re.MULTILINE)
    require(version, "Expected the pinned Node distribution version")
    names = [f"node-{version[1]}-{suffix}" for suffix in ("win-x64.zip", "linux-x64.tar.xz", "linux-arm64.tar.xz")]
    for name in names:
        if (cache / name).exists():
            os.link(normal(cache / name), local / name)
    command(["uv", "run", "--python", "3.12", "scripts/package-coordinator.py"], source, timeout=1200)
    for name in names:
        if not (cache / name).exists():
            os.link(normal(local / name), cache / name)


def required(name):
    if name == MAC:
        return "Luma.app/Contents/Resources/", {"Luma.app/Contents/MacOS/Luma", "Luma.app/Contents/Info.plist"}
    if name == WIN:
        return "coordinator/", WINDOWS_INPUTS | {"Luma.ico", "Start Here.txt"}
    if name in PORTABLE:
        prefix = name.removesuffix(".tar.gz") + "/"
        return prefix + "coordinator/", {prefix + n for n in ("Luma.sh", "README.txt", "Luma.png")}
    require(name == "Luma-App-Icons.zip", "Unexpected release archive")
    return "", {"Luma.icns", "Luma.ico", "Luma.png"}


def verify_archive(path, source=None, runtime=(), *, prior=False):
    prefix, needed = required(path.name)
    compare, seen = {}, set()
    if prefix:
        needed |= {prefix + n for n in ("hub/server.js", "web/index.html", "Node-LICENSE.txt", "package.json",
                                        "node.exe" if path.name == WIN else "node")}
        # Ship Luma's notice beside the portable launcher or inside the signed Mac app.
        notice = prefix.removesuffix("coordinator/") + "Luma-LICENSE.txt"
        # An earlier release holds the notice of its own time.
        if prior:
            needed.add(notice)
        else:
            compare[notice] = digest((source or ROOT) / "LICENSE")
        if source:
            compare.update({prefix + n: digest(source / n) for n in runtime})
            if path.name == WIN:
                compare.update({n: digest(source / "windows/build/release" / n) for n in WINDOWS_INPUTS})
            if path.name == MAC:
                base = source / "mac/bin"
                for item in (base / "Luma.app").rglob("*"):
                    require(not item.is_symlink(), "Unexpected link in Mac build")
                    if item.is_file():
                        relative, value = item.relative_to(base).as_posix(), digest(item)
                        require(compare.setdefault(relative, value) == value, "Stale Mac asset: " + relative)
    markers = [os.fsencode(Path.home()) + b"/", b"GOCSPX-", b"sb_secret_"]
    # Code holds the bare prefix and the bare headers: the hub's own check of a key, Node and jose. A key has its data.
    keys = re.compile(rb"sb_publishable_[A-Za-z0-9_-]{8}|-----BEGIN (?:RSA |OPENSSH |EC |ENCRYPTED |DSA )?PRIVATE KEY-----"
                      rb"(?:\\r|\\n|\s)*(?:Proc-Type:|[A-Za-z0-9+/=]{40})")
    size = 0

    def check(name, length, stream):
        nonlocal size
        key, member = name.casefold(), PurePosixPath(name)
        require(key not in seen and len(seen) < 4096 and str(member) == name and not member.is_absolute()
                and ".." not in member.parts and "\\" not in name and ":" not in name and not PRIVATE.search(key),
                "Unexpected, duplicate or private path in " + path.name)
        require(not key.endswith((".apk", ".ipa", ".msi", ".dmg", ".pkg")), "Unexpected nested installer in " + path.name)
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
                require(not any(s in window for s in markers) and not keys.search(window), "Possible private data in " + path.name)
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


def verify(folder, source=None, runtime=()):
    hashes = checksums(folder)
    for name in sorted(CORE | {"Luma-App-Icons.zip"}):
        verify_archive(folder / name, source, runtime)
        print("Verified", name, flush=True)
    command(["/usr/bin/hdiutil", "verify", "-quiet", folder / DMG], ROOT, timeout=180)
    return hashes


class Distribution(NamedTuple):
    team: str
    profile: str


# This Mac's own certificate: no Apple team and nothing to notarize.
SELF_SIGNED = Distribution(None, None)


def distribution(team, profile, self_signed=False):
    if self_signed:
        require(team is None and profile is None, "--self-signed goes without --developer-id and --notary-profile.")
        return SELF_SIGNED
    if team is None and profile is None:
        return None
    require(team and profile, "Pass --developer-id and --notary-profile together.")
    require(re.fullmatch(r"[A-Z0-9]{10}", team), "Expected a 10-character Apple team ID.")
    require(profile.isprintable() and profile == profile.strip() and not profile.startswith("-")
            and "/" not in profile and "\\" not in profile,
            "Use the name of an existing notarytool Keychain profile.")
    return Distribution(team, profile)


def previous_app(work, signing):
    # Read the previous launcher from the verified release, never from the
    # development machine's installed app. A hash-bound (ad hoc) signature
    # may be replaced by any build, a self-signed one only by the same
    # certificate. Unknown signatures fail closed.
    archive = ROOT / "releases" / MAC
    launcher = work / "temp" / "previous-Luma"
    with zipfile.ZipFile(archive) as bundle:
        entries = [entry for entry in bundle.infolist() if entry.filename == "Luma.app/Contents/MacOS/Luma"]
        require(len(entries) == 1 and 0 < entries[0].file_size <= 160 * MIB, "Invalid prior Mac launcher")
        with bundle.open(entries[0]) as stream, launcher.open("xb") as output:
            shutil.copyfileobj(stream, output)
    requirement = command(["/usr/bin/codesign", "--display", "-r-", launcher], ROOT, capture=True)
    if re.fullmatch(rb'(?:# )?designated => cdhash H"[0-9a-fA-F]{40,64}"', requirement.strip()):
        return None
    require(signing, "The prior release uses a signing identity. Use --self-signed, "
            "or --developer-id and --notary-profile, as it did.")
    if signing == SELF_SIGNED:
        own = command([sys.executable, "mac/signing.py", "identity", "--self-signed"], ROOT, capture=True)
        prefix = work / "temp" / "previous-cert"
        command(["/usr/bin/codesign", "--display", "--extract-certificates=" + str(prefix), launcher], ROOT)
        certificate = prefix.with_name(prefix.name + "0")
        require(certificate.is_file() and
                hashlib.sha1(certificate.read_bytes()).hexdigest().upper() == own.strip().decode("ascii"),
                "The prior release is signed with another certificate than this Mac's ~/.luma/signing.")
    verify_archive(archive, prior=True)
    return unpack_app(archive, work / "temp" / "previous")


def unpack_app(archive, folder):
    # Called only after verify_archive validates paths, modes and size limits.
    folder.mkdir()
    command(["/usr/bin/ditto", "-x", "-k", "--noextattr", "--noqtn", archive, folder], ROOT, timeout=180)
    return folder / "Luma.app"


def notarize(archive, target, profile):
    print("Submitting", archive.name, "to Apple for notarization.", flush=True)
    reply = command(["/usr/bin/xcrun", "notarytool", "submit", archive, "--keychain-profile", profile,
                     "--output-format", "json", "--wait", "--timeout", "1h"], ROOT, timeout=4200, capture=True)
    result = json.loads(reply)
    require(isinstance(result, dict) and result.get("status") == "Accepted",
            "Apple did not accept " + archive.name + ". Check notarytool history and log before retrying.")
    command(["/usr/bin/xcrun", "stapler", "staple", target], ROOT, timeout=300)
    command(["/usr/bin/xcrun", "stapler", "validate", target], ROOT, timeout=300)


def notarize_image(stage, fingerprint, profile):
    image = stage / DMG
    identifier = "local.luma.mac.dmg"
    requirement = f'identifier "{identifier}" and anchor apple generic and certificate leaf = H"{fingerprint}"'
    verify_image = ["/usr/bin/codesign", "--verify", "--strict", "--test-requirement", "=" + requirement, image]
    checksums(stage)
    command(["/usr/bin/codesign", "--sign", fingerprint, "--timestamp", "--identifier", identifier, image],
            ROOT, timeout=300)
    command(verify_image, ROOT)
    notarize(image, image, profile)
    command(verify_image, ROOT)
    write_manifest(stage, "Luma-Extras-SHA256SUMS")


def build(work, commit, signing=None, *, initial=False):
    previous = None if initial else previous_app(work, signing)
    source, runtime = snapshot(work, commit)
    stage = work / "release"
    stage.mkdir()
    flags = []
    if signing:
        flags = ["--self-signed"] if signing == SELF_SIGNED else ["--developer-id", signing.team]
    signer = [sys.executable, "mac/signing.py"]
    if signing:
        fingerprint = command([*signer, "identity", *flags], source, capture=True).strip().decode("ascii")
        require(re.fullmatch(r"[A-Fa-f0-9]{40}", fingerprint), "Expected a signing certificate fingerprint")
    else:
        print("Building an ad hoc Mac release without notarization.", flush=True)
    command(["/bin/bash", "mac/build.sh", "--bundle", *flags], source, timeout=900)
    archive = stage / MAC
    app = source / "mac/bin/Luma.app"
    pack = ["/usr/bin/zip", "-Xqry", archive, app.name]
    command(pack, app.parent, timeout=180)
    if signing:
        continuity = ["--previous", previous] if previous else []
        command([*signer, "verify", app, *flags, *continuity], source, timeout=300)
        verify_archive(archive, source, runtime)
        if signing.profile:
            # ZIPs cannot carry a stapled ticket themselves. Staple the contained
            # app, rebuild the ZIP and validate the copy customers will extract.
            notarize(archive, app, signing.profile)
            archive.unlink()
            command(pack, app.parent, timeout=180)
            verify_archive(archive, source, runtime)
        extracted = unpack_app(archive, work / "temp" / "packed")
        command([*signer, "verify", extracted, *flags, *continuity], source, timeout=300)
        if signing.profile:
            command(["/usr/bin/xcrun", "stapler", "validate", extracted], ROOT, timeout=300)
    package_coordinator(source)
    for name in PORTABLE:
        normal(source / "tmp/pool-builds" / name).replace(stage / name)
    write_manifest(stage, "SHA256SUMS")
    extras = work / "extras"
    command(["uv", "run", "--python", "3.12", "scripts/package-downloads.py", stage, extras], source, timeout=900)
    for name in EXTRA | {"Luma-Extras-SHA256SUMS"}:
        normal(extras / name).replace(stage / name)
    if signing and signing.profile:
        notarize_image(stage, fingerprint, signing.profile)
    staged = verify(stage, source, runtime)
    # Smoke-test this commit before the atomic directory exchange.
    command([sys.executable, "scripts/verify-installers.py", stage], source, timeout=300)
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


def draft_base(history, repository):
    """Return the previous stable tag, an empty initial base, or None to skip."""
    import plistlib
    from xml.etree import ElementTree

    version = json.loads((ROOT / "package.json").read_text())["version"]
    require(re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+", version), "Expected a stable desktop version")
    tag = "v" + version
    if any(row["tag_name"] == tag for row in history):
        return None
    stable = [row["tag_name"] for row in history if not row["draft"] and not row["prerelease"]
              and re.fullmatch(r"v[0-9]+[.][0-9]+[.][0-9]+", row["tag_name"])]
    def number(value):
        return tuple(map(int, value[1:].split(".")))
    previous = max(stable, key=number, default="")
    if previous and number(tag) <= number(previous):
        return None
    require(previous or (not history and repository != "kaikoh95/luma"), "Missing prior stable release")
    require(not any(row["draft"] for row in history), "Resolve the pending draft before building another")
    mac = plistlib.loads((ROOT / "mac/Launcher/Info.plist").read_bytes())
    windows = ElementTree.parse(ROOT / "windows/Luma.Windows.csproj").findtext("PropertyGroup/Version")
    require(mac["CFBundleShortVersionString"] == windows == version and
            f"export const releaseTag='{tag}'" in (ROOT / "web/release.js").read_text(),
            "Align package, Mac, Windows and web release versions")
    return previous


def prior_set(current, initial):
    if initial:
        require(not os.path.lexists(current), "Initial build requires an absent releases directory")
        return {}
    return checksums(current, allow_legacy=True)


def refresh(check_only=False, signing=None, *, initial=False):
    current, temp = ROOT / "releases", ROOT / "tmp"
    temp.mkdir(exist_ok=True)
    fd = os.open(directory(temp) / "release.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "rb+") as lock:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and
                stat.S_IMODE(info.st_mode) == 0o600, "Unsafe release lock")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another release build is already running") from None
        commit = head()
        old = prior_set(current, initial)
        with workspace(lock) as scratch:
            stage, new = build(scratch, commit, signing, initial=initial)
            require(head() == commit and prior_set(current, initial) == old,
                    "The checkout or current releases changed during packaging")
            if check_only:
                print("Staged build verified. Keeping existing releases.")
                return
            if initial:
                stage.rename(current)
                print("Verified initial releases for", commit)
                return
            swap(stage, current)
        try:
            clean_duplicates(temp / "pool-builds", old, new)
        except OSError:
            print("Release installed. Could not clean older staging duplicates.", file=sys.stderr)
        print("Verified and replaced local releases for", commit)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--initial", action="store_true", help="Build the first installer set in a new checkout")
    group.add_argument("--verify-only", action="store_true", help="Check existing downloads without building")
    group.add_argument("--check-only", action="store_true", help="Build and verify, then discard staging")
    parser.add_argument("--developer-id", metavar="TEAMID", help="Sign using the team's Developer ID Application identity")
    parser.add_argument("--notary-profile", metavar="PROFILE",
                        help="Submit the Mac ZIP and DMG to Apple via this notarytool Keychain profile, even with --check-only")
    parser.add_argument("--self-signed", action="store_true",
                        help="Sign the Mac app with this Mac's own certificate, without notarization")
    args = parser.parse_args()
    signing = distribution(args.developer_id, args.notary_profile, args.self_signed)
    require(not (args.verify_only and signing), "Offline verification does not sign or submit builds.")
    require(sys.platform == "darwin" and platform.machine() == "arm64", "Use an Apple silicon Mac")
    if args.verify_only:
        verify(ROOT / "releases")
    else:
        refresh(args.check_only, signing, initial=args.initial)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        main()
    except (ValueError, OSError, zipfile.BadZipFile, subprocess.TimeoutExpired, KeyboardInterrupt) as error:
        sys.exit("Release stopped. " + (str(error) or "Interrupted"))

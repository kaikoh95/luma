#!/usr/bin/env python3
"""Check locally built Luma release files against this checkout on an Apple silicon build Mac.

Run on the output of our build process. The smoke tests load the packaged JS
with this host's Node and test fixtures. Foreign executables are never run.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import stat
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
MAIN = {"Luma-" + n for n in ("macOS-arm64.zip", "Windows-x64.zip", "Linux-x64.tar.gz",
                             "Linux-arm64.tar.gz", "Android-debug.apk", "iOS-unsigned.ipa", "iOS-source.zip")}
EXTRA = {"Luma-App-Icons.zip", "Luma-macOS-arm64.dmg"}
CHECKS = {"SHA256SUMS": MAIN, "Luma-Extras-SHA256SUMS": EXTRA}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def verify_hashes(folder):
    for manifest, expected in CHECKS.items():
        entries = (folder / manifest).read_text().splitlines()
        hashes = {filename: value for value, filename in (line.split() for line in entries)}
        require(len(entries) == len(expected) and hashes.keys() == expected, "Unexpected entries in " + manifest)
        for name, value in hashes.items():
            path = folder / name
            require(not path.is_symlink() and path.is_file() and digest(path) == value, "Checksum mismatch for " + name)


def unpack(path, root):
    # Only normal files and directories are valid in the staged archives.
    seen = set()

    def write(name, mode, blob):
        key = name.casefold()
        p = PurePosixPath(name)
        require(not p.is_absolute() and str(p) == name and ".." not in p.parts and "\\" not in name and
                ":" not in name and key not in seen and not mode & 0o7000, "Unexpected archive entry")
        require(not key.endswith((".pem", ".key", ".p12", ".mobileprovision", ".keystore", ".jks")) and
                p.name not in ("luma.json", ".env", "supabase.json", "tunnel.json"), "Private material in package")
        seen.add(key)
        dest = root / p
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(blob)
        dest.chmod(mode & 0o755 or 0o644)

    if path.suffix == ".gz":
        with tarfile.open(path, "r|gz") as archive:
            for member in archive:
                require(member.isfile(), "Unexpected tar member")
                write(member.name, member.mode, archive.extractfile(member).read())
    else:
        with zipfile.ZipFile(path) as archive:
            for member in archive.infolist():
                if member.is_dir():
                    continue
                mode = member.external_attr >> 16
                require(stat.S_IFMT(mode) in (0, stat.S_IFREG), "Unexpected ZIP member")
                write(member.filename, mode, archive.read(member))


SMOKE = r"""
import assert from 'node:assert/strict'
import {start} from './hub/server.js'
const app=await start({dir:process.argv[1],port:0,lanPort:0,catalog:{apps:[],browsers:[]},hosts:()=>[],
  sample:()=>({cores:2}),execute:null,think:null,providerKey:null,
  providerFetch:async()=>Response.json({models:[],object:'list',data:[]}),
  agentOptions:{scanApps:async()=>[],scanCLI:async()=>[]}})
try{
  const base='http://127.0.0.1:'+app.port
  for(const file of ['/health','/','/app.js','/local-snapshot.js','/note-recorder.js','/note-recorder.css','/note-editor.js','/note-editor.css','/note-library.js','/note-library.css','/note-lines.js','/note-source.js','/note-source.css','/note-passages.js','/session-view.js','/session-view.css','/install','/agent.js','/icons.js','/panels.css','/release.js','/usage-chart.js','/usage-chart.css','/usage-search.js','/agent-files.js','/schedule-time.js','/usage-report.js','/table-data.js','/table-preview.js','/table-preview.css']){
    const reply=await fetch(base+file)
    assert.equal(reply.status,200,file)
    const text=await reply.text()
    assert.ok(text.length,file)
    if(file==='/agent.js') assert.ok(text.includes('agent-discovery'))
  }
  const scan=await app.hub.agent.handle('mac',{op:'scan'})
  assert.deepEqual(scan.discovery.servers.map(s=>s.id).sort(),['llamacpp','lmstudio','ollama'])
  assert.equal(app.hub.data.devices.length,0)
}finally{app.close()}
"""


def smoke(folder):
    for pattern in ("hub/*.js", "web/*.js", "web/*.css", "web/*.html"):
        for file in ROOT.glob(pattern):
            rel = file.relative_to(ROOT)
            require(digest(folder / rel) == digest(file), "Stale file " + str(rel))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("NODE_", "LUMA_"))}
    with tempfile.TemporaryDirectory() as home:
        subprocess.run(["node", "--input-type=module", "-e", SMOKE, home], check=True, cwd=folder, env=env, timeout=25)


def pe64(path):
    with path.open("rb") as f:
        require(f.read(2) == b"MZ", "Missing DOS header")
        f.seek(60)
        f.seek(int.from_bytes(f.read(4), "little"))
        require(f.read(6) == b"PE\0\0\x64\x86", "Expected x64 PE")


def check(name, root):
    if name.startswith("Luma-Linux-"):
        arch = name.split("-")[-1].split(".")[0]
        base = root / ("Luma-Linux-" + arch)
        start, node = base / "Luma.sh", base / "coordinator/node"
        require(all(p.stat().st_mode & 0o111 for p in (node, start)), "Missing executable bit")
        with node.open("rb") as f:
            header = f.read(20)
        require(header[:6] == b"\x7fELF\x02\x01" and int.from_bytes(header[18:], "little") ==
                {"x64": 62, "arm64": 183}[arch], "Wrong Linux CPU")
        subprocess.run(["/bin/sh", "-n", start], check=True)
        require("Scan this computer" in (base / "README.txt").read_text(), "Missing Linux setup instructions")
        smoke(base / "coordinator")
    elif name.startswith("Luma-Windows"):
        pe64(root / "Luma.exe")
        pe64(root / "coordinator/node.exe")
        require(digest(root / "Luma.exe") == digest(ROOT / "windows/build/release/Luma.exe"), "Stale Windows app")
        require("Scan this computer" in (root / "Start Here.txt").read_text(), "Missing Windows setup instructions")
        smoke(root / "coordinator")
    elif name.startswith("Luma-macOS"):
        app = root / "Luma.app"
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        require(info["CFBundleShortVersionString"] == VERSION and not info.get("LSUIElement"), "Expected desktop Mac build")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
        signed = subprocess.check_output(["codesign", "-d", "--entitlements", "-", "--xml", app])
        require(plistlib.loads(signed) == {"com.apple.security.device.audio-input": True},
                "Check microphone access in the signed Mac bundle")
        require(info.get("NSMicrophoneUsageDescription", "").strip(), "Missing microphone permission message")
        for binary in ("MacOS/Luma", "Resources/node"):
            subprocess.run(["lipo", app / "Contents" / binary, "-verify_arch", "arm64"], check=True)
        smoke(app / "Contents/Resources")
    elif name.endswith(".ipa"):
        app = root / "Payload/Luma.app"
        stamps = []
        for bundle in (app, app / "PlugIns/LumaQuick.appex"):
            info = plistlib.loads((bundle / "Info.plist").read_bytes())
            stamps.append((info["CFBundleShortVersionString"], info["CFBundleVersion"]))
            require(info["CFBundleSupportedPlatforms"] == ["iPhoneOS"], "Expected device SDK build")
            exe = bundle / info["CFBundleExecutable"]
            require(exe.stat().st_mode & 0o111, "Missing iPhone executable bit")
            subprocess.run(["lipo", exe, "-verify_arch", "arm64"], check=True)
        require(stamps[0] == stamps[1], "Widget and app versions differ")
        project = (ROOT / "ios/Luma.xcodeproj/project.pbxproj").read_text()
        version, build = stamps[0]
        for setting, value in (("MARKETING_VERSION", version), ("CURRENT_PROJECT_VERSION", build)):
            declared = set(re.findall(r"^\s*" + setting + r"\s*=\s*([\d.]+);", project, re.M))
            require(declared == {value}, "iPhone archive differs from project " + setting)
        guide = (ROOT / "docs/install.md").read_text()
        require(f"version {version}, build {build}." in guide, "Update the iPhone version in the installation guide")
    elif name.endswith("source.zip"):
        base = root / "ios"
        require((base / "package-ipa.sh").stat().st_mode & 0o111, "Missing packaging script executable bit")
        for file in base.rglob("*"):
            if file.is_file():
                require(digest(file) == digest(ROOT / file.relative_to(root)), "Stale iOS source")
    elif name.endswith("Icons.zip"):
        require({p.name for p in root.iterdir()} == {"Luma.icns", "Luma.ico", "Luma.png"}, "Incomplete icon pack")


def android(path):
    env = dict(os.environ)
    env.setdefault("JAVA_HOME", "/Applications/Android Studio.app/Contents/jbr/Contents/Home")
    sdk = Path(env.get("ANDROID_HOME") or env.get("ANDROID_SDK_ROOT") or Path.home() / "Library/Android/sdk")
    tools = sdk / "build-tools/35.0.0"
    subprocess.run([tools / "zipalign", "-c", "4", path], check=True, env=env)
    subprocess.run([tools / "apksigner", "verify", path], check=True, env=env)
    out = subprocess.check_output([tools / "aapt2", "dump", "badging", path], text=True, env=env)
    for value in ("package: name='app.luma'", "versionName='" + VERSION + "'", "launchable-activity: name='app.luma.MainActivity'"):
        require(value in out, "Check APK manifest and launcher")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder.resolve()
    verify_hashes(folder)
    for name in sorted(MAIN | EXTRA):
        path = folder / name
        if name.endswith(".dmg"):
            subprocess.run(["hdiutil", "verify", "-quiet", path], check=True)
        else:
            with tempfile.TemporaryDirectory() as temp:
                unpack(path, Path(temp))
                check(name, Path(temp))
            if name.endswith(".apk"):
                android(path)
        print("Verified", name, flush=True)


if __name__ == "__main__":
    main()

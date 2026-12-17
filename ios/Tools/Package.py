"""Build only from package-ipa.sh. No signing, profile lookup or device calls here."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib

IOS = Path(__file__).resolve().parents[1]
BUILD = IOS / ".build"
WIDGET = "PlugIns/LumaQuick.appex"
CATALOG = "Luma/Assets.xcassets/AppIcon.appiconset"
ICONS = (60, 40, 29, 20)
BINARIES = {"Luma", WIDGET + "/LumaQuick"}
# Explicit allowlist. Never archive a developer's checkout or DerivedData recursively.
SOURCES = """
Luma/Actions.swift Luma/ClipboardView.swift Luma/CloudTask.swift Luma/Companion.swift
Luma/Goals.swift Luma/Home.swift Luma/Hub.swift Luma/Info.plist Luma/Library.swift
Luma/LocalStore.swift Luma/LumaApp.swift Luma/Media.swift Luma/Pairing.swift
Luma/Portal.swift Luma/Protocol.swift Luma/Resources.swift Luma/Routing.swift Luma/Schedules.swift
Luma/Sharing.swift Luma/Shortcuts.swift Luma/Usage.swift Luma/Workspace.swift
Luma/Assets.xcassets/AccentColor.colorset/Contents.json
Luma/Assets.xcassets/AppIcon.appiconset/Contents.json
Luma/Assets.xcassets/AppIcon.appiconset/Luma.png
Luma/Assets.xcassets/AppIcon.appiconset/LumaDark.png
Luma/Assets.xcassets/Contents.json
Luma.xcodeproj/project.pbxproj Luma.xcodeproj/xcshareddata/xcschemes/Luma.xcscheme
README.md Shared/LumaStyle.swift Shared/orb.png Tests/ProtocolSmoke.swift Tests/check.mjs
Tests/cloudFixture.mjs Tools/AppIcons.py Tools/Package.py Widget/Info.plist Widget/LumaQuick.swift
check.sh package-ipa.sh
""".split()


def require(condition, reason):
    if not condition:
        raise SystemExit("Packaging stopped. " + reason)


def private_scan(blob):
    # Device executables legitimately link the system frameworks and Swift libraries.
    private_paths = rb"/(?:users|home|volumes|private|tmp|var/folders|applications/xcode[^/]*)/"
    sensitive = (rb"(?:sk-|xai-|ghp_|github_pat_|AIza)[0-9A-Za-z_-]{14,}|"
                 rb"-----BEGIN [A-Z0-9 ]{0,20}PRIVATE KEY-----|"
                 rb"luma://pair\?[^\s]{0,180}(?:code|pin)=[a-zA-Z0-9_-]{20,}|"
                 rb"(?i:bearer\s+[a-z0-9_=-]{24,})")
    require(not re.search(private_paths, blob, re.I) and not re.search(sensitive, blob),
            "A personal path or credential-like value was found.")
    require(not re.search(rb"(?i:development_team|provisioning_profile_specifier|code_sign_identity)[ \t]*=[ \t]*\x22?[A-Za-z0-9]", blob),
            "Remove private signing settings before creating a public package.")


def png(data, size):
    """Check the actual opaque 8-bit RGB bitmap and discard encoder metadata."""
    require(data[:8] == b"\x89PNG\r\n\x1a\n", "Invalid icon format.")
    output, pixels, pos = bytearray(data[:8]), bytearray(), 8
    ended = False
    while pos < len(data):
        count, kind = struct.unpack_from(">I4s", data, pos)
        end = pos + count + 12
        content = data[pos+8:end-4]
        require(end <= len(data) and not ended and
                zlib.crc32(kind + content) == struct.unpack_from(">I", data, end-4)[0],
                "Invalid icon data.")
        if kind == b"IHDR":
            require(pos == 8 and struct.unpack(">IIBBBBB", content) == (size, size, 8, 2, 0, 0, 0),
                    "Expected an opaque RGB iPhone icon at the requested size.")
        if kind == b"IDAT":
            pixels.extend(content)
        ended = kind == b"IEND"
        if kind in (b"IHDR", b"sRGB", b"gAMA", b"cHRM", b"IDAT", b"IEND"):
            output.extend(data[pos:end])
        pos = end
    require(ended and len(zlib.decompress(pixels)) == (size * 3 + 1) * size, "Incomplete icon bitmap.")
    return bytes(output)


def add_icons(app):
    source = IOS / CATALOG / "Luma.png"
    for filename in ("Luma.png", "LumaDark.png"):
        data = (source.parent / filename).read_bytes()
        require(data == png(data, 1024), "Remove source icon metadata first.")
    names = []
    for points in ICONS:
        name = f"AppIcon{points}x{points}"
        names.append(name)
        for scale in (2, 3):
            size = str(points * scale)
            target = app / f"{name}@{scale}x.png"
            subprocess.run(["/usr/bin/sips", "-s", "format", "png", "-z", size, size,
                            source, "--out", target], check=True, stdout=subprocess.DEVNULL)
            target.write_bytes(png(target.read_bytes(), int(size)))
    path = app / "Info.plist"
    info = plistlib.loads(path.read_bytes())
    info["CFBundleIcons"] = {"CFBundlePrimaryIcon": {"CFBundleIconFiles": names, "UIPrerenderedIcon": True}}
    info["CFBundleIconFiles"] = names
    path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))


def executable(data, signed):
    magic, cpu, _, kind, count, size, flags, _ = struct.unpack_from("<8I", data)
    require(magic == 0xfeedfacf and cpu == 0x0100000c and kind == 2 and flags & 0x200000,
            "Expected an arm64 PIE executable.")
    pos, platform, signature = 32, None, False
    for _ in range(count):
        command, length = struct.unpack_from("<II", data, pos)
        require(8 <= length <= len(data)-pos, "Invalid load command.")
        if command == 0x32:  # LC_BUILD_VERSION, 2 is physical iOS
            platform = struct.unpack_from("<I", data, pos + 8)[0]
        if command == 0x1d:
            signature = True
        if command in (0xc, 0x80000018, 0x8000001c, 0x8000001f):
            offset = struct.unpack_from("<I", data, pos + 8)[0]
            path = data[pos+offset:pos+length].split(b"\0")[0]
            require(path.startswith((b"@rpath/", b"@loader_path/", b"@executable_path/",
                                     b"/usr/lib/", b"/System/Library/")), "Unexpected linked library or run path.")
        pos += length
    require(pos == 32+size and platform == 2 and signature == signed, "Incorrect device platform or signing mode.")
    for marker in (b"__DWARF", b"XCTest.framework", b".debug.dylib", b"iPhoneSimulator", b"get-task-allow"):
        require(marker not in data or (signed and marker == b"get-task-allow"), "Debug build data was detected.")


def payload(app, signed):
    require(app.name == "Luma.app" and app.is_dir() and app.resolve() == app and BUILD in app.parents,
            "Expected a fresh local Release product.")
    for p in app.rglob("*"):
        require(not p.is_symlink() and (p.is_dir() or p.is_file()), "Unexpected bundle entry.")
    if not signed:
        add_icons(app)
    files = {str(p.relative_to(app)): p.read_bytes() for p in app.rglob("*") if p.is_file()}
    # Xcode can encode copied artwork as device-optimized CgBI PNG. Restore
    # the exact repository bytes only in the unsigned archive. Keep signed
    # resources byte-for-byte unchanged.
    art = (IOS/"Shared/orb.png").read_bytes()
    original = files.get("orb.png", b"")
    require(original and original == files.get(WIDGET+"/orb.png") and
            (original == art or (original[12:16] == b"CgBI" and original[28:40] == art[12:24])),
            "Missing companion artwork.")
    if not signed:
        files["orb.png"] = files[WIDGET+"/orb.png"] = art
    version, team = None, None
    for directory, name, bundle_type in (("", "Luma", "APPL"), (WIDGET+"/", "LumaQuick", "XPC!")):
        info = plistlib.loads(files[directory+"Info.plist"])
        require(info["CFBundleExecutable"] == name and info["CFBundlePackageType"] == bundle_type and
                info["CFBundleSupportedPlatforms"] == ["iPhoneOS"] and info["DTPlatformName"] == "iphoneos" and
                info["DTSDKName"].startswith("iphoneos") and info["UIDeviceFamily"] == [1] and
                info["MinimumOSVersion"] == "17.0", "Unexpected bundle metadata.")
        executable(files[directory+name], signed)
        stamp = (info["CFBundleShortVersionString"], info["CFBundleVersion"])
        if not directory:
            version, bundle = stamp, info["CFBundleIdentifier"]
            require(signed or bundle == "local.luma.companion", "Use the public bundle identifiers for unsigned releases.")
            require({s for t in info["CFBundleURLTypes"] for s in t["CFBundleURLSchemes"]} == {"luma", "lumaquick"},
                    "The iPhone app is missing its URL schemes.")
            require(all(info.get(key) for key in ("NSCameraUsageDescription", "NSLocalNetworkUsageDescription",
                                                  "NSRemindersFullAccessUsageDescription")), "Missing permission explanations.")
            if not signed:
                require(info["CFBundleIcons"]["CFBundlePrimaryIcon"]["CFBundleIconFiles"] ==
                        [f"AppIcon{s}x{s}" for s in ICONS], "Missing iPhone icons.")
        else:
            require(info["CFBundleIdentifier"] == bundle+".quick" and stamp == version and
                    info["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.widgetkit-extension",
                    "Widget version or bundle identifier mismatch.")
        if signed:
            require(directory+"embedded.mobileprovision" in files, "Both targets need local provisioning profiles.")
            subprocess.run(["/usr/bin/codesign", "--verify", "--strict", app/directory], check=True)
            details = subprocess.run(["/usr/bin/codesign", "-dvv", app/directory], check=True, capture_output=True)
            match = re.search(rb"(?m)^TeamIdentifier=([A-Z0-9]{10})$", details.stderr)
            require(match and (not team or match[1] == team), "Both targets need the same signing team.")
            team = match[1]
    require(json.loads(files["Metadata.appintents/extract.actionsdata"]).get("actions") and
            json.loads(files["Metadata.appintents/version.json"]).get("version"), "Missing Shortcuts metadata.")
    if not signed:
        icons = {f"AppIcon{s}x{s}@{scale}x.png" for s in ICONS for scale in (2, 3)}
        known = {"PkgInfo", "Info.plist", "orb.png", WIDGET+"/Info.plist", WIDGET+"/orb.png",
                 "Metadata.appintents/version.json", "Metadata.appintents/extract.actionsdata",
                 "Metadata.appintents/root.ssu.yaml"} | BINARIES | icons
        require(set(files) <= known and icons <= set(files), "Unexpected resources or missing icons in unsigned build.")
        for path, data in files.items():
            private_scan(data)
            if path.endswith(".plist"):
                metadata = plistlib.loads(data)
                require(not set(metadata).intersection({"TeamIdentifier","DTProvisioningProfileName","ProvisionedDevices",
                                                        "ApplicationIdentifierPrefix"}), "Private signing metadata detected.")
    else:
        require("Assets.car" in files, "Check the signed app’s asset catalog.")
    return {"Payload/Luma.app/"+k: (data, k in BINARIES) for k, data in files.items()}


def sources():
    entries = {}
    for item in SOURCES:
        path = IOS/item
        require(path.is_file() and path == path.resolve() and len(path.parts) > len(IOS.parts), "Invalid source path.")
        data = path.read_bytes()
        private_scan(data)
        entries["ios/"+item] = (data, item.endswith(".sh"))
    return entries


def archive(target, entries, private=False):
    with tempfile.TemporaryDirectory(dir=BUILD) as scratch:
        stage = Path(scratch)/target.name
        with zipfile.ZipFile(stage, "w") as out:
            for name, (data, executable_file) in sorted(entries.items()):
                info = zipfile.ZipInfo(name)
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | (0o755 if executable_file else 0o644)) << 16
                out.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        with zipfile.ZipFile(stage) as z:
            require(z.testzip() is None and len(z.infolist()) == len(entries), "Archive validation failed.")
            for info in z.infolist():
                data, mode = entries[info.filename]
                require(z.read(info) == data and not info.extra and not info.comment and
                        (info.external_attr >> 16) == (stat.S_IFREG | (0o755 if mode else 0o644)),
                        "Unexpected archive metadata or contents.")
        stage.chmod(0o600 if private else 0o644)
        stage.replace(target)
        print("Verified", target.name, hashlib.sha256(target.read_bytes()).hexdigest())


def main():
    app, mode, release = sys.argv[1:]
    require(mode in ("unsigned","signed") and release in ("yes","no"), "Unknown mode.")
    signed = mode == "signed"
    require(not (signed and release == "yes"), "Signed packages must remain private.")
    require(BUILD.is_dir() and BUILD.resolve() == BUILD and "releases" not in BUILD.parts,
            "Choose a private project directory.")
    dest = IOS.parent/"releases" if release == "yes" else BUILD
    require(not dest.is_symlink(), "Use a local output directory.")
    dest.mkdir(exist_ok=True)
    entries = payload(Path(app), signed)
    if release == "yes":
        archive(dest/"Luma-iOS-source.zip", sources())
    archive(dest/("Luma-iOS-local.ipa" if signed else "Luma-iOS-unsigned.ipa"), entries, signed)


if __name__ == "__main__":
    main()

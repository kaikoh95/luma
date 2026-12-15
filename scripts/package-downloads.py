#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow==13.0.0", "ds-store==1.3.4", "mac-alias==2.2.4", "pefile==2024.8.26"]
# ///
"""Build optional branded downloads from a verified release without rebuilding any app."""
import argparse
from contextlib import contextmanager
import hashlib
import io
from pathlib import Path
import plistlib
import stat
import struct
import subprocess
import tempfile
import time
import zipfile

from ds_store import DSStore
from mac_alias import Alias
import pefile
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
MAC = "Luma-macOS-arm64"
APP = "Luma.app"
LAYOUT = {APP: (173, 203), "Applications": (487, 203)}
WIDTH, HEIGHT = 660, 390
ICON = "Luma.app/Contents/Resources/luma.icns"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def command(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE).stdout


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def release_file(source, name):
    path = source / name
    expected = [p[0] for line in (source / "SHA256SUMS").read_text().splitlines()
                if len(p := line.split()) == 2 and p[1] == name]
    check(not path.is_symlink() and expected == [digest(path)], f"Checksum mismatch for {name}")
    return path


def icons(source, app, output):
    # Check the actual PE resources, including the tiny Explorer sizes.
    ico = (ROOT / "windows/Luma.ico").read_bytes()
    count = struct.unpack_from("<H", ico, 4)[0]
    frames = []
    for i in range(count):
        size, offset = struct.unpack_from("<II", ico, 14 + i * 16)
        frames.append(ico[offset:offset + size])
    with zipfile.ZipFile(release_file(source, "Luma-Windows-x64.zip")) as win:
        exe = pefile.PE(data=win.read("Luma.exe"), fast_load=True)
        exe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_RESOURCE"]])
        embedded = []
        for group in exe.DIRECTORY_ENTRY_RESOURCE.entries:
            if group.id == pefile.RESOURCE_TYPE["RT_ICON"]:
                for entry in group.directory.entries:
                    data = entry.directory.entries[0].data.struct
                    embedded.append(exe.get_data(data.OffsetToData, data.Size))
    check(len(frames) == 7 and sorted(frames) == sorted(embedded), "Windows icon mismatch")
    icns = app.read(ICON)
    check(icns == (ROOT / "web/luma.icns").read_bytes(), "Mac icon mismatch")
    png = (ROOT / "site/public/icon-512.png").read_bytes()
    files = {"Luma.icns": icns, "Luma.ico": ico, "Luma.png": png}
    check(Image.open(io.BytesIO(png)).size == (512, 512), "Expected 512px PNG")
    with zipfile.ZipFile(output, "x") as bundle:
        for name, data in files.items():
            item = zipfile.ZipInfo(name)
            item.create_system = 3
            item.external_attr = (stat.S_IFREG | 0o644) << 16
            bundle.writestr(item, data)
    with zipfile.ZipFile(output) as bundle:
        check(bundle.testzip() is None and all(bundle.read(k) == v for k, v in files.items()), "Bad icon pack")


def artwork(version):
    """Draw at 3x and let Finder select the correct 1x or 2x TIFF layer."""
    s = 3
    image = Image.new("RGB", (WIDTH * s, HEIGHT * s), "#f8fbfa")
    gradient = Image.radial_gradient("L").point(lambda n: round(255 * (1 - n / 255) ** 2))

    def glow(x, y, radius, color):
        side = 2 * radius * s
        mask = gradient.resize((side, side), Image.Resampling.BICUBIC)
        image.paste(color, ((x - radius) * s, (y - radius) * s,
                            (x + radius) * s, (y + radius) * s), mask)

    glow(54, 8, 410, "#b8eddf")
    glow(645, 364, 375, "#c5efea")
    glow(635, -28, 284, "#ffe8cc")
    draw = ImageDraw.Draw(image, "RGBA")

    def label(y, text, size, weight, color):
        font = ImageFont.truetype("/System/Library/Fonts/Avenir Next.ttc", size * s, index=weight)
        draw.text((WIDTH * s / 2, y * s), text, fill=color, font=font, anchor="mm")

    for x, y in [(-45, -24), (714, 430)]:
        for radius in (146, 160, 174):
            draw.ellipse(((x - radius) * s, (y - radius) * s, (x + radius) * s, (y + radius) * s),
                         outline=(255, 255, 255, 155), width=2)
    for x, y, r, color in [(115, 55, 8, "#58b7a7"), (131, 44, 4, "#90c9bb"),
                            (562, 80, 7, "#e6ae70"), (550, 69, 3, "#efcda1")]:
        points = [(x, y - r), (x + r / 4, y - r / 4), (x + r, y), (x + r / 4, y + r / 4),
                  (x, y + r), (x - r / 4, y + r / 4), (x - r, y), (x - r / 4, y - r / 4)]
        draw.polygon([(x * s, y * s) for x, y in points], fill=color)
    label(54, "Install Luma", 35, 2, "#123f3a")
    label(98, "Drag Luma into the Applications folder.", 17, 5, "#416861")
    draw.rounded_rectangle((290 * s, 200 * s, 369 * s, 206 * s), radius=3 * s, fill="#218276")
    for y in (183, 223):
        draw.line((350 * s, y * s, 370 * s, 203 * s), fill="#218276", width=6 * s)
        draw.ellipse((347 * s, (y - 3) * s, 353 * s, (y + 3) * s), fill="#218276")
    draw.ellipse((367 * s, 200 * s, 373 * s, 206 * s), fill="#218276")
    for x, color in [(272, "#b4ddd4"), (282, "#66bcae")]:
        draw.ellipse(((x - 2) * s, 201 * s, (x + 2) * s, 205 * s), fill=color)
    draw.line((100 * s, 314 * s, 560 * s, 314 * s), fill="#cbe3dd", width=2)
    label(342, f"Version {version}    ·    Apple silicon    ·    macOS 14 or later", 13, 5, "#486c65")
    return image


def finder(volume, work, version):
    image = artwork(version)
    layers = []
    for scale in (1, 2):
        path = work / f"art-{scale}.tiff"
        image.resize((WIDTH * scale, HEIGHT * scale), Image.Resampling.LANCZOS).save(
            path, dpi=(72 * scale, 72 * scale), compression="tiff_lzw")
        layers.append(path)
    background = volume / ".background.tiff"
    command("/usr/bin/tiffutil", "-cathidpicheck", *layers, "-out", background)
    alias = Alias.for_file(str(background))
    alias.volume.posix_path = "/Volumes/Luma"
    alias.target.folder_name = "Luma"
    options = {
        "viewOptionsVersion": 1, "backgroundType": 2, "backgroundImageAlias": alias.to_bytes(),
        "backgroundColorRed": 0.97, "backgroundColorGreen": 0.98, "backgroundColorBlue": 0.98,
        "gridOffsetX": 0.0, "gridOffsetY": 0.0, "gridSpacing": 80.0, "arrangeBy": "none",
        "showIconPreview": False, "showItemInfo": False, "labelOnBottom": True, "textSize": 14.0,
        "iconSize": 124.0, "scrollPositionX": 0.0, "scrollPositionY": 0.0,
    }
    with DSStore.open(str(volume / ".DS_Store"), "w+") as ds:
        ds["."]["vSrn"] = ("long", 1)
        ds["."]["bwsp"] = {
            "WindowBounds": f"{{{{150, 120}}, {{{WIDTH}, {HEIGHT}}}}}",
            "ShowStatusBar": False, "ShowToolbar": False, "ShowTabView": False,
            "ShowPathbar": False, "ShowSidebar": False, "ContainerShowSidebar": False,
            "PreviewPaneVisibility": False, "SidebarWidth": 0,
        }
        ds["."]["icvl"] = ("type", "icnv")
        ds["."]["icvp"] = options
        for item, location in LAYOUT.items():
            ds[item]["Iloc"] = location
    command("/usr/bin/SetFile", "-a", "C", volume)


@contextmanager
def mounted(image, work, readonly=False):
    volume = work / "volume"
    volume.mkdir(exist_ok=True)
    options = ["-readonly"] if readonly else []
    command("/usr/bin/hdiutil", "attach", "-nobrowse", "-noautoopen", "-mountpoint", volume,
            *options, image)
    try:
        check(volume.is_mount(), "The image did not mount")
        yield volume
    finally:
        for attempt in range(4):
            try:
                command("/usr/bin/hdiutil", "detach", volume)
                break
            except subprocess.CalledProcessError:
                if attempt == 3:
                    raise
                time.sleep(1)


def app_files(app, volume, verify=False):
    expected = set()
    for item in app.infolist():
        relative = Path(item.filename)
        mode = item.external_attr >> 16
        check(relative.parts[0] == APP and ".." not in relative.parts and relative not in expected,
              "Unexpected app path")
        expected.add(relative)
        path = volume / relative
        if item.is_dir():
            if not verify:
                path.mkdir(mode=0o755, parents=True, exist_ok=True)
            continue
        check(stat.S_ISREG(mode), "The app contains a link or special file")
        if verify:
            check(not path.is_symlink() and path.read_bytes() == app.read(item), "App contents changed")
            check(path.stat().st_mode & 0o777 == mode & 0o777, "App file permissions changed")
        else:
            with path.open("xb") as stream:
                stream.write(app.read(item))
            path.chmod(mode & 0o777)
    if verify:
        actual = {Path(APP)} | {p.relative_to(volume) for p in (volume / APP).rglob("*")}
        check(expected == actual, "The disk image contains unexpected files")
    command("/usr/bin/codesign", "--verify", "--deep", "--strict", volume / APP)


def disk_image(app, work, output):
    notice = ROOT / "LICENSE"
    check(not notice.is_symlink() and notice.is_file() and notice.stat().st_size > 0 and
          app.read("Luma.app/Contents/Resources/Luma-LICENSE.txt") == notice.read_bytes(),
          "Missing or outdated Luma license in the Mac app")
    info = plistlib.loads(app.read("Luma.app/Contents/Info.plist"))
    check(info["CFBundleIconFile"] == "luma.icns" and info["CFBundleIdentifier"] == "local.luma.mac",
          "Expected the branded Luma app")
    version = info["CFBundleShortVersionString"]
    size = 40 + sum(item.file_size for item in app.infolist()) // 1048576
    writable = work / "image.dmg"
    command("/usr/bin/hdiutil", "create", "-size", f"{size}m", "-fs", "HFS+",
            "-volname", "Luma", "-nospotlight", writable)
    with mounted(writable, work) as volume:
        app_files(app, volume)
        (volume / "Applications").symlink_to("/Applications")
        (volume / ".VolumeIcon.icns").write_bytes(app.read(ICON))
        finder(volume, work, version)
    command("/usr/bin/hdiutil", "convert", writable, "-format", "UDZO", "-o", output)
    command("/usr/bin/hdiutil", "verify", output)
    with mounted(output, work, readonly=True) as volume:
        app_files(app, volume, verify=True)
        check({p.name for p in volume.iterdir() if not p.name.startswith(".")} == set(LAYOUT), "Unexpected payload")
        check((volume / "Applications").readlink() == Path("/Applications"), "Applications shortcut mismatch")
        check((volume / ".VolumeIcon.icns").read_bytes() == app.read(ICON), "Volume icon mismatch")
        check(b"C" in command("/usr/bin/GetFileInfo", "-a", volume), "Missing volume icon flag")
        with DSStore.open(str(volume / ".DS_Store"), "r") as ds:
            check(all(ds[k]["Iloc"] == xy for k, xy in LAYOUT.items()), "Finder layout mismatch")
            alias = Alias.from_bytes(ds["."]["icvp"]["backgroundImageAlias"])
            check(alias.volume.posix_path == "/Volumes/Luma" and alias.target.posix_path == "/.background.tiff",
                  "Background alias mismatch")
        with Image.open(volume / ".background.tiff") as background:
            check(background.n_frames == 2, "Missing Retina background")
            for frame in (0, 1):
                background.seek(frame)
                check(background.size == (WIDTH * (frame + 1), HEIGHT * (frame + 1)), "Background size mismatch")
    print(f"Verified Luma {version}, signed app bytes, launcher icons, Finder layout and disk image.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Directory containing release ZIPs and SHA256SUMS")
    parser.add_argument("destination", type=Path, help="New output folder")
    args = parser.parse_args()
    check(not args.destination.exists(), "Choose a new output folder")
    with tempfile.TemporaryDirectory(prefix="luma-downloads-") as temp:
        work = Path(temp).resolve()
        disk, pack = work / (MAC + ".dmg"), work / "Luma-App-Icons.zip"
        with zipfile.ZipFile(release_file(args.source, MAC + ".zip")) as app:
            icons(args.source, app, pack)
            disk_image(app, work, disk)
        args.destination.mkdir(parents=True)
        checksums = ""
        for item in (disk, pack):
            target = args.destination / item.name
            with target.open("xb") as stream:
                stream.write(item.read_bytes())
            checksums += f"{digest(target)}  {target.name}\n"
        (args.destination / "Luma-Extras-SHA256SUMS").write_text(checksums)
        print(checksums, end="")


if __name__ == "__main__":
    main()

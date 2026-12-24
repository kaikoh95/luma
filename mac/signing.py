"""Sign a staged Luma bundle, or check identity continuity before a Mac update.

Apple's default designated requirements bind both the signer and code identifier.
Use them as issued. A bundle identifier by itself never establishes continuity.
"""
import argparse
import hashlib
from pathlib import Path
import plistlib
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

CODESIGN = "/usr/bin/codesign"
APP_ID = "local.luma.mac"
HELPERS = ("luma-action", "luma-credentials", "luma-intelligence", "luma-peer", "luma-transcribe")
INSTALLED = Path("/Applications/Luma.app")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def codesign(*args):
    result = subprocess.run([CODESIGN, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, timeout=120)
    require(result.returncode == 0, "Signature check or signing failed for " + Path(args[-1]).name +
            ". Check the certificate, Keychain access and signature compatibility.")
    return result.stdout + result.stderr


def identity(developer_id, development, listing=None):
    """Resolve only valid full fingerprint or team matches, never substring matches."""
    if developer_id:
        require(re.fullmatch(r"[A-Z0-9]{10}", developer_id), "Expected a 10-character Apple team ID.")
    else:
        require(re.fullmatch(r"[A-Fa-f0-9]{40}", development or ""),
                "Select the full Apple Development certificate fingerprint from security find-identity.")
    if listing is None:
        listing = subprocess.check_output(["/usr/bin/security", "find-identity", "-v", "-p", "codesigning"],
                                          text=True, timeout=30)
    matches = set()
    for fingerprint, name in re.findall(r'^\s*\d+\) ([0-9A-Fa-f]{40}) "([^"]+)"\s*$', listing, re.M):
        if developer_id:
            if name.startswith("Developer ID Application: ") and name.endswith(" (" + developer_id + ")"):
                matches.add(fingerprint.upper())
        elif name.startswith("Apple Development: ") and fingerprint.upper() == development.upper():
            matches.add(fingerprint.upper())
    require(len(matches) == 1, "Expected one valid matching Apple signing identity in Keychain. "
            "Check Xcode → Settings → Accounts → Manage Certificates. No ad hoc fallback.")
    return matches.pop()


def leaf(path):
    # Export just the public certificate chain from a signed executable.
    with TemporaryDirectory() as folder:
        prefix = Path(folder) / "cert"
        codesign("--display", "--extract-certificates=" + str(prefix), path)
        der = prefix.with_name("cert0")
        require(der.is_file(), "This build has no signing certificate. Choose an Apple identity for the first build.")
        # codesign uses a SHA-1 fingerprint to name a Keychain identity.
        return hashlib.sha1(der.read_bytes()).hexdigest().upper()


def components(app, before=False):
    info = app / "Contents/Info.plist"
    helpers = app / "Contents/Resources/mac/bin"
    require(app.is_dir() and not app.is_symlink() and info.is_file() and not info.is_symlink(),
            "Expected a real Luma app bundle.")
    metadata = plistlib.loads(info.read_bytes())
    require(metadata.get("CFBundleIdentifier") == APP_ID and metadata.get("CFBundleExecutable") == "Luma",
            "Unexpected Mac app identifier or executable.")
    require(helpers.is_dir() and not helpers.is_symlink(), "Sign a bundled app built with --bundle.")
    require({item.name for item in helpers.iterdir()} <= set(HELPERS), "Unknown bundled helper.")
    files = {}
    for name in HELPERS:
        path = helpers / name
        optional = ("luma-intelligence", "luma-transcribe") + (("luma-peer",) if before else ())
        if name in optional and not path.exists() and not path.is_symlink():
            continue
        require(path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(app.resolve()),
                "Missing or linked " + name)
        files[name] = path
    files[APP_ID] = app
    return files


def bundled_node(app):
    path = app / "Contents/Resources/node"
    if not path.exists() and not path.is_symlink():
        return None
    require(path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(app.resolve()),
            "Missing or linked node")
    return path


def apple_requirement(identifier, team=None):
    requirement = f'identifier "{identifier}" and anchor apple generic'
    if team:
        require(re.fullmatch(r"[A-Z0-9]{10}", team), "Invalid Developer ID team.")
        return (requirement + f' and certificate leaf[subject.OU] = "{team}"'
                " and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
                " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists")
    return requirement + " and certificate leaf[field.1.2.840.113635.100.6.1.12] exists"


def verify(path, requirement):
    codesign("--verify", "--strict", "--test-requirement", "=" + requirement, path)


def designated(path):
    output = codesign("--display", "-r-", path)
    match = re.search(r"^designated => (.+)$", output, re.M)
    require(match and not match[1].startswith("cdhash "), "Missing a stable designated requirement.")
    return match[1]


def continuity(previous, current):
    old = components(previous, before=True)
    new = components(current)
    for identifier in old.keys() & new.keys():
        # Ask macOS to evaluate each requirement against the other version.
        verify(new[identifier], designated(old[identifier]))
        verify(old[identifier], designated(new[identifier]))


def check(app, team=None, fingerprint=None, previous=None, before=False):
    files = components(app, before)
    # The app before keeps whatever signature its Node came with.
    node = None if before else bundled_node(app)
    if node:
        files["node"] = node
    codesign("--verify", "--strict", "--deep", app)
    # Helpers and Node under Resources are sealed as data by the outer signature.
    # Check each independently, the new app's Node included.
    for identifier, path in files.items():
        verify(path, apple_requirement(identifier, team))
        if fingerprint:
            require(leaf(path) == fingerprint, "Unexpected signing certificate for " + identifier)
    if previous:
        continuity(previous, app)


def sign(app, fingerprint, team=None, previous=None):
    files = components(app)
    flags = ["--force", "--sign", fingerprint, "--options", "runtime",
             "--timestamp" if team else "--timestamp=none"]
    node = bundled_node(app)
    if node:
        files["node"] = node
        files[APP_ID] = files.pop(APP_ID)  # Node is sealed by the app, so it is signed first.
    for identifier, path in files.items():
        extra = ["--identifier", identifier]
        if identifier == APP_ID:
            extra.extend(["--entitlements", Path(__file__).parent / "Launcher/Luma.entitlements"])
        elif identifier == "node":
            extra.extend(["--entitlements", Path(__file__).parent / "Launcher/Node.entitlements"])
        codesign(*flags, *extra, path)
    check(app, team, fingerprint, previous)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("identity", "sign", "verify"))
    parser.add_argument("app", type=Path, nargs="?")
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--developer-id", metavar="TEAM")
    choice.add_argument("--development", metavar="FINGERPRINT")
    choice.add_argument("--local-update", action="store_true",
                        help="Reuse the installed Apple Development identity and check compatibility.")
    parser.add_argument("--previous", type=Path, help="Require mutually compatible designated requirements.")
    options = parser.parse_args()
    previous = options.previous
    development = options.development
    if options.local_update:
        previous = previous or INSTALLED
        development = leaf(previous)
        check(previous, fingerprint=development, before=True)
    if options.action == "identity":
        print(identity(options.developer_id, development))
        return
    require(options.app, "Specify a Luma.app bundle.")
    if options.action == "verify":
        check(options.app, options.developer_id, development.upper() if development else None, previous)
    else:
        require(options.app.resolve() != INSTALLED.resolve(), "Never sign the installed app in place.")
        signer = identity(options.developer_id, development)
        sign(options.app, signer, options.developer_id, previous)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError, plistlib.InvalidFileException) as error:
        sys.exit("Mac signing stopped. " + str(error))

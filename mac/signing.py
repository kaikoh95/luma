"""Sign a staged Luma bundle, or check identity continuity before a Mac update.

Apple's default designated requirements bind both the signer and code identifier.
Use them as issued. A bundle identifier by itself never establishes continuity.
"""
import argparse
import hashlib
import os
from pathlib import Path
import plistlib
import re
import secrets
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory

CODESIGN = "/usr/bin/codesign"
APP_ID = "local.luma.mac"
HELPERS = ("luma-action", "luma-credentials", "luma-intelligence", "luma-peer", "luma-transcribe")
INSTALLED = Path("/Applications/Luma.app")
LOCAL_NAME = "Luma Local Signing"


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


def quiet(*args):
    # Some of these arguments hold the keychain password, so no error repeats them.
    try:
        code = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120).returncode
    except subprocess.TimeoutExpired:
        code = None
    require(code == 0, "Local signing failed at " + Path(args[0]).name + " " + args[1] + ".")


def local_folder():
    return Path.home() / ".luma/signing"


def local_fingerprint(folder):
    require((folder / "made").is_file(), "No local signing certificate in " + str(folder) + ".")
    der = ssl.PEM_cert_to_DER_cert((folder / "cert.pem").read_text("ascii").strip())
    return hashlib.sha1(der).hexdigest().upper()


def local_identity(folder):
    """The keychain that holds this Mac's own certificate, made on first use."""
    os.umask(0o077)
    made = folder / "made"
    new = not made.is_file()
    if new:
        require(not os.path.lexists(folder), str(folder) + " is incomplete. If no app was ever signed "
                "with it, remove that folder and run again.")
        folder.mkdir(parents=True)
    # The keychain search list belongs to a home folder. This one has its own, so the
    # person's login keychain and search list stay as they are.
    home = folder / "home"
    (home / "Library/Preferences").mkdir(parents=True, exist_ok=True)
    os.environ.update(HOME=str(home), CFFIXED_USER_HOME=str(home))
    keychain, secret = folder / "luma.keychain-db", folder / "password"
    if new:
        password = secrets.token_hex(24)
        secret.write_text(password, "ascii")
        config, key, archive = folder / "cert.cnf", folder / "key.pem", folder / "id.p12"
        config.write_text("[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=" + LOCAL_NAME +
                          "\n[e]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\n"
                          "extendedKeyUsage=critical,codeSigning\n", "ascii")
        try:
            quiet("/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650",
                  "-config", str(config), "-keyout", str(key), "-out", str(folder / "cert.pem"))
            quiet("/usr/bin/openssl", "pkcs12", "-export", "-inkey", str(key), "-in", str(folder / "cert.pem"),
                  "-out", str(archive), "-passout", "file:" + str(secret), "-name", LOCAL_NAME)
            quiet("/usr/bin/security", "create-keychain", "-p", password, str(keychain))
            quiet("/usr/bin/security", "set-keychain-settings", str(keychain))
            quiet("/usr/bin/security", "unlock-keychain", "-p", password, str(keychain))
            quiet("/usr/bin/security", "import", str(archive), "-k", str(keychain), "-P", password,
                  "-T", CODESIGN)
            quiet("/usr/bin/security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:",
                  "-s", "-k", password, str(keychain))
        finally:
            key.unlink(missing_ok=True)
            archive.unlink(missing_ok=True)
        made.touch()
    require(keychain.is_file() and secret.is_file(), str(folder) + " has lost its keychain or password.")
    quiet("/usr/bin/security", "unlock-keychain", "-p", secret.read_text("ascii"), str(keychain))
    quiet("/usr/bin/security", "list-keychains", "-d", "user", "-s", str(keychain))
    return keychain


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


def bundled_library(app):
    """The direct line's native library, which Node loads. It comes from npm and is signed here like Node."""
    found = sorted(app.glob("Contents/Resources/node_modules/@node-datachannel/darwin-*/node_datachannel.node"))
    require(len(found) <= 1, "Unknown bundled library.")
    if not found:
        return None
    path = found[0]
    require(path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(app.resolve()),
            "Missing or linked library")
    return path


def apple_requirement(identifier, team=None):
    requirement = f'identifier "{identifier}" and anchor apple generic'
    if team:
        require(re.fullmatch(r"[A-Z0-9]{10}", team), "Invalid Developer ID team.")
        return (requirement + f' and certificate leaf[subject.OU] = "{team}"'
                " and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
                " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists")
    return requirement + " and certificate leaf[field.1.2.840.113635.100.6.1.12] exists"


def local_requirement(identifier, fingerprint):
    return f'identifier "{identifier}" and certificate leaf = H"{fingerprint}"'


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


def check(app, team=None, fingerprint=None, previous=None, before=False, local=False):
    files = components(app, before)
    # The app before keeps whatever signature its Node came with.
    library = None if before else bundled_library(app)
    if library:
        files["node-datachannel"] = library
    node = None if before else bundled_node(app)
    if node:
        files["node"] = node
    codesign("--verify", "--strict", "--deep", app)
    # Helpers and Node under Resources are sealed as data by the outer signature.
    # Check each independently, the new app's Node included.
    for identifier, path in files.items():
        verify(path, local_requirement(identifier, fingerprint) if local
               else apple_requirement(identifier, team))
        if fingerprint:
            require(leaf(path) == fingerprint, "Unexpected signing certificate for " + identifier)
    if previous:
        continuity(previous, app)


def sign(app, fingerprint, team=None, previous=None, keychain=None):
    files = components(app)
    flags = ["--force", "--sign", fingerprint, "--options", "runtime",
             "--timestamp" if team else "--timestamp=none"]
    if keychain:
        flags.extend(["--keychain", keychain])
    library = bundled_library(app)
    if library:
        files["node-datachannel"] = library
        files[APP_ID] = files.pop(APP_ID)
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
    check(app, team, fingerprint, previous, local=bool(keychain))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("identity", "sign", "verify"))
    parser.add_argument("app", type=Path, nargs="?")
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--developer-id", metavar="TEAM")
    choice.add_argument("--development", metavar="FINGERPRINT")
    choice.add_argument("--self-signed", action="store_true",
                        help="Sign with the certificate this Mac makes once and keeps in ~/.luma/signing")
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
    if options.self_signed:
        folder, keychain = local_folder(), None
        if options.action != "verify":
            keychain = local_identity(folder)
        fingerprint = local_fingerprint(folder)
        if options.action == "identity":
            print(fingerprint)
            return
        require(options.app, "Specify a Luma.app bundle.")
        if options.action == "verify":
            check(options.app, fingerprint=fingerprint, previous=previous, local=True)
        else:
            require(options.app.resolve() != INSTALLED.resolve(), "Build the app somewhere else first.")
            sign(options.app, fingerprint, previous=previous, keychain=keychain)
        return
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

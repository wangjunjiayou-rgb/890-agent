"""Linux host-side transaction for the 890 Windows beta feed. Run via publish-windows-beta.ps1."""

import argparse
import contextlib
import fcntl
import hashlib
import os
from pathlib import Path
import re
import shutil
import tempfile


FEED = Path("/var/www/890agent-downloads/updates/desktop/beta/windows-x64")
STAGING = Path("/home/ubuntu/.cache/890agent-publish/beta-windows-x64")
SEMVER = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?")
ALIASES = {"latest.yml": ".current/latest.yml", "download.exe": ".current/download.exe"}


def precedence(version):
    m = SEMVER.fullmatch(version)
    if not m:
        raise ValueError("Invalid semantic version")
    major, minor, patch, prerelease, build = m.groups()
    fields = prerelease.split(".") if prerelease else []
    if any(not field or (field.isdigit() and len(field) > 1 and field[0] == "0") for field in fields):
        raise ValueError("Invalid prerelease identifier")
    if build and not all(build.split(".")):
        raise ValueError("Invalid build identifier")
    identifiers = tuple((0, int(field)) if field.isdigit() else (1, field) for field in fields)
    return int(major), int(minor), int(patch), not bool(fields), identifiers


def digest(file):
    sha = hashlib.sha512()
    for block in iter(lambda: file.read(1024 * 1024), b""):
        sha.update(block)
    return sha.hexdigest()


def install_once(source, target, expected):
    if target.is_symlink():
        raise ValueError(f"Refusing unexpected symlink {target.name}")
    if target.exists():
        with target.open("rb") as existing:
            if digest(existing) != expected:
                raise ValueError(f"Existing version asset differs: {target.name}")
        return
    temp = None
    try:
        with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW), "rb") as incoming:
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as out:
                temp = Path(out.name)
                shutil.copyfileobj(incoming, out, 1024 * 1024)
                out.flush()
                os.fsync(out.fileno())
        with temp.open("rb") as saved:
            if digest(saved) != expected:
                raise ValueError(f"Incomplete upload or SHA-512 mismatch: {target.name}")
        temp.chmod(0o644)
        temp.replace(target)
    finally:
        if temp:
            temp.unlink(missing_ok=True)


def ensure_link(link, target):
    if os.path.lexists(link):
        if not link.is_symlink() or os.readlink(link) != target:
            raise ValueError(f"Existing {link.name} is not the managed download pointer")
    else:
        link.symlink_to(target)


def publish(mode, version, hashes, root=FEED, staging=STAGING):
    incoming_version = precedence(version)
    if len(hashes) != 3 or any(not re.fullmatch("[a-fA-F0-9]{128}", sha) for sha in hashes):
        raise ValueError("Expected three full SHA-512 hashes")
    exe = f"890-Agent-{version}-x64.exe"
    root.mkdir(parents=True, exist_ok=True, mode=0o755)
    with (root / ".publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for name, destination in ALIASES.items():
            path = root / name
            if os.path.lexists(path) and (not path.is_symlink() or os.readlink(path) != destination):
                raise ValueError(f"Refusing to change unmanaged {name}")
        pointer = root / ".current"
        if os.path.lexists(pointer):
            current = os.readlink(pointer)
            current_version = Path(current).name
            if current != f".releases/{current_version}":
                raise ValueError("Unexpected current release pointer")
            if current_version != version and precedence(current_version) >= incoming_version:
                raise ValueError(f"Refusing downgrade or equal-precedence replacement of {current_version}")

        release = root / ".releases" / version
        if mode == "stage":
            release.mkdir(parents=True, exist_ok=True, mode=0o755)
        for name, target, expected in zip((exe, exe + ".blockmap", "latest.yml"),
                                           (root / exe, root / (exe + ".blockmap"), release / "latest.yml"),
                                           hashes):
            if mode in ("mirror", "activate") and not target.is_file():
                raise ValueError(f"Missing staged asset: {target.name}")
            install_once(staging / version / name, target, expected.lower())
        if mode == "stage":
            ensure_link(release / "download.exe", "../../" + exe)
            return
        if mode == "mirror":
            (release / ".shanghai").touch(mode=0o644, exist_ok=True)
            return
        for name, destination in ALIASES.items():
            ensure_link(root / name, destination)
        pending = root / ".current-next"
        with contextlib.suppress(FileNotFoundError):
            pending.unlink()
        pending.symlink_to(f".releases/{version}")
        pending.replace(pointer)


if __name__ == "__main__":
    os.umask(0o022)
    args = argparse.ArgumentParser()
    args.add_argument("mode", choices=("stage", "mirror", "activate"))
    args.add_argument("version")
    args.add_argument("hashes", nargs=3)
    inputs = args.parse_args()
    publish(inputs.mode, inputs.version, inputs.hashes)

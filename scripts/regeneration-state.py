#!/usr/bin/env python3
"""Seal or restore the dashboard's current private state outside the Git checkout."""

import argparse
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


def crypt(mode, source, target, key, gnupg):
    command = [
        "gpg",
        "--no-options",
        "--homedir",
        str(gnupg),
        "--batch",
        "--no-tty",
        "--pinentry-mode",
        "loopback",
        "--no-symkey-cache",
        "--passphrase-fd",
        "0",
        "--status-fd",
        "1",
        "--output",
        str(target),
    ]
    if mode == "seal":
        command.extend(
            ["--symmetric", "--cipher-algo", "AES256", "--compress-algo", "none"]
        )
    else:
        command.append("--decrypt")
    result = subprocess.run(
        [*command, str(source)], input=key + b"\n", stdout=subprocess.PIPE, check=True
    )
    if mode == "restore":
        tags = {
            line.split()[1]
            for line in result.stdout.splitlines()
            if line.startswith(b"[GNUPG:] ")
        }
        if not {b"NEED_PASSPHRASE_SYM", b"GOODMDC", b"DECRYPTION_OKAY"} <= tags:
            raise ValueError("cache must have authenticated symmetric encryption")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["seal", "restore"])
    parser.add_argument("selector")
    parser.add_argument("state", type=Path)
    parser.add_argument("ciphertext", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if not re.fullmatch(r"public-sigstore-auth-v1/[a-f0-9]{64}", args.selector):
        parser.error("invalid verification-generation selector")
    key = os.environ.pop("DASHBOARD_STATE_KEY", "").encode()
    if len(key) < 32 or b"\n" in key or b"\r" in key:
        parser.error(
            "configure a dedicated single-line DASHBOARD_STATE_KEY of at least 32 bytes"
        )
    checkout = Path(
        subprocess.check_output(
            ["git", "rev-parse", "--show-toplevel"], text=True
        ).strip()
    ).resolve()
    state = args.state.resolve()
    ciphertext = args.ciphertext.resolve()
    if (
        any(p.is_relative_to(checkout) for p in [state, ciphertext])
        or checkout.is_relative_to(state)
        or ciphertext.is_relative_to(state)
    ):
        parser.error("state and ciphertext must be separate paths outside the checkout")
    allowed = [Path("store") / args.selector, Path("operator") / args.selector]
    with tempfile.TemporaryDirectory(dir=ciphertext.parent) as temporary:
        scratch = Path(temporary)
        gnupg = scratch / "gpg"
        gnupg.mkdir(mode=0o700)
        archive = scratch / "state.tar.gz"
        if args.mode == "seal":
            with tarfile.open(archive, "w:gz", dereference=True) as tar:
                for prefix in allowed:
                    directory = state / prefix
                    if not directory.is_dir() or directory.resolve() != directory:
                        raise ValueError("selected state directory missing or invalid")
                    for item in [directory, *sorted(directory.rglob("*"))]:
                        if item.is_symlink() or not (item.is_dir() or item.is_file()):
                            raise ValueError(
                                "private state contains a nonregular entry"
                            )
                        tar.add(item, arcname=item.relative_to(state), recursive=False)
            sealed = scratch / "state.gpg"
            crypt("seal", archive, sealed, key, gnupg)
            sealed.replace(ciphertext)
            return
        if state.exists():
            raise ValueError("restore destination must be new")
        crypt("restore", ciphertext, archive, key, gnupg)
        with tempfile.TemporaryDirectory(dir=state.parent) as stage:
            restored = Path(stage) / "restored"
            restored.mkdir()
            seen = set()
            with tarfile.open(archive, "r:gz") as tar:
                for member in tar:
                    path = Path(member.name)
                    if (
                        not (member.isfile() or member.isdir())
                        or ".." in path.parts
                        or path in seen
                        or not any(path.is_relative_to(prefix) for prefix in allowed)
                    ):
                        raise ValueError(
                            "archive contains an invalid private state entry"
                        )
                    seen.add(path)
                    target = restored / path
                    if member.isdir():
                        target.mkdir(parents=True, exist_ok=True)
                    else:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with (
                            tar.extractfile(member) as contents,
                            target.open("xb") as output,
                        ):
                            shutil.copyfileobj(contents, output)
            if not all((restored / prefix).is_dir() for prefix in allowed):
                raise ValueError("archive does not contain both selected namespaces")
            restored.rename(state)


if __name__ == "__main__":
    main()

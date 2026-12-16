"""Run from the project root with python -m tswfix."""

import argparse
import os
from hashlib import sha256
from pathlib import Path
import struct
import sys
import zlib

from .build import build, sources, unpack, verify, write_output
from .model import CORE
from .targets import TARGETS


def content_root(given):
    suffix = Path("WindowsNoEditor/TS2Prototype/Content")
    if given:
        root = Path(given).expanduser()
        choices = [root, root / suffix]
    elif os.name == "nt":
        choices = []
        for drive in "CDEFGHIJKLMNOPQRSTUVWXYZ":
            for library in ("SteamLibrary", "Program Files (x86)/Steam"):
                choices.append(Path(drive + ":/") / library / "steamapps/common/Train Sim World 7" / suffix)
    else:
        choices = []
    for folder in choices:
        if (folder / "Paks" / CORE).is_file():
            return folder.resolve()
    raise FileNotFoundError("Set TSW_CONTENT or supply --content pointing to TSW7 or TS2Prototype/Content")


def run(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("inspect", "build", "verify", "replay", "check"))
    parser.add_argument("target", choices=(*TARGETS, "all"), nargs="?", default="all")
    parser.add_argument("--content", default=os.getenv("TSW_CONTENT"), help="TSW7 root or Content folder")
    parser.add_argument("--out", type=Path, default=Path("dist"), help="build destination or verify source")
    parser.add_argument("--require-receivers", action="store_true",
                        help="require both optional Class 66 receiver DLCs in check/replay")
    args = parser.parse_args(argv)
    if not __debug__:
        parser.error("Remove -O and PYTHONOPTIMIZE so replay assertions are active")
    targets = list(TARGETS.values()) if args.target == "all" else [TARGETS[args.target]]
    if args.require_receivers and (args.action not in ("check", "replay") or
                                   not any(t.supports_receivers for t in targets)):
        parser.error("--require-receivers is for MU replay/check only")
    content = None if args.action == "verify" else content_root(args.content)
    if content:
        print("Content:", content)
    pending = []
    for target in targets:
        if args.action == "inspect":
            sources(content, target, report=True)
            continue
        if args.action == "verify":
            data = (args.out / target.filename).read_bytes()
        else:
            data = build(content, target)
        if args.action in ("check", "verify"):
            verify(data, target)
        if args.action in ("replay", "check"):
            assets = unpack(data, target)
            target.replay(content, assets, args.require_receivers and target.supports_receivers)
        digest = sha256(data).hexdigest()
        status = "release match" if digest == target.sha256 else "development build"
        print(target.filename, len(data), digest, status)
        if args.action == "build":
            pending.append((target, data))
    for target, data in pending:
        print("Wrote", write_output(args.out, content, target, data))


if __name__ == "__main__":
    try:
        run()
    except (OSError, ValueError, KeyError, struct.error, zlib.error) as error:
        sys.exit(f"Build tools: {error}")

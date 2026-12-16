"""Shared stock paths and the patch and replay interface for each mod."""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from zlib import crc32

from .asset import Asset

CORE = "TS2Prototype-WindowsNoEditor.pak"
STOCK_PREFIX = "TS2Prototype/Plugins/DLC/"


@dataclass(frozen=True)
class Target:
    mod: str
    version: str
    dlc: str
    plugin: str
    paths: dict[str, str]
    core: dict[str, str]
    inputs: dict[str, tuple[str, str]]
    seed_text: str
    filename: str
    sha256: str
    patch: Callable[[str, Asset, dict[str, bytes]], Asset]
    replay: Callable[[Path, dict[str, Asset], bool], None]
    supports_receivers: bool = False

    @property
    def seed(self):
        return crc32(self.seed_text.encode("ascii"))

    @property
    def registry(self):
        return self.plugin + "/AssetRegistry.bin"

"""Small public fixtures. No Steam installation or game data is needed."""

from io import BytesIO
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from tswfix.asset import Asset, word
from tswfix.build import check_hash, verify, write_output
from tswfix.pak import MOUNT, REGISTRY, Pak, build_pak, encode, path_hash
from tswfix.targets import BR145, MU
from tswfix.vm import Code, decode


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.files = {
            "Sample/AssetRegistry.bin": REGISTRY,
            "Sample/Content/Small.uasset": b"abc" * 2700,
            "Sample/Content/Large.uexp": bytes(range(256)) * 513,
        }
        self.data = build_pak(self.files, 123)

    def test_round_trip_and_order(self):
        self.assertEqual(build_pak(self.files, 123), self.data)
        archive = Pak(BytesIO(self.data))
        self.assertEqual(archive.mount, MOUNT)
        self.assertEqual(list(archive.files), list(self.files))
        archive.verify(self.files, 123)
        for name, expected in self.files.items():
            self.assertEqual(archive.get(name), expected)
            self.assertEqual(path_hash(name, 123), path_hash(name.upper(), 123))

    def test_corrupted_payload(self):
        changed = bytearray(self.data)
        changed[73] ^= 1
        with self.assertRaisesRegex(ValueError, "payload checksum"):
            Pak(BytesIO(changed)).verify(self.files, 123)

    def test_corrupted_index(self):
        changed = bytearray(self.data)
        offset, = struct.unpack_from("<Q", changed, len(changed) - 221 + 25)
        changed[offset] ^= 1
        with self.assertRaisesRegex(ValueError, "index checksum"):
            Pak(BytesIO(changed))

    def test_wrong_allowlist_or_seed(self):
        archive = Pak(BytesIO(self.data))
        for files, seed in (({}, 123), (self.files, 321)):
            with self.assertRaises(ValueError):
                archive.verify(files, seed)

    def test_invalid_path(self):
        for key in ("../bad", "/abs", "plugin/../asset", "plugin\\asset"):
            with self.assertRaises(ValueError):
                build_pak({key: REGISTRY}, 123)


class ScriptTests(unittest.TestCase):
    @staticmethod
    def fixture(code):
        # A synthetic UFunction with no name or object references.
        asset = Asset.__new__(Asset)
        asset.exports = {1: "Demo"}
        asset.raw = {1: struct.pack("<ii", len(code), len(code)) + code + bytes(12)}
        return asset

    def test_branch_relocation(self):
        asset = self.fixture(b"\x06" + word(5) + b"\x04\x0b\x53")
        builder = Code(asset, 1)
        builder.copy(0)
        builder.add(b"\x0b")
        for addr in (5, 7):
            builder.copy(addr)
        asset.raw[1] = builder.finish()
        decoded = decode(asset, 1)
        self.assertEqual(decoded[0], ("goto 6", 5))
        self.assertEqual(decoded[6], ("return ", 8))

    def test_jump_into_operand(self):
        asset = self.fixture(b"\x06" + word(2) + b"\x04\x0b\x53")
        with self.assertRaisesRegex(ValueError, "Invalid target"):
            decode(asset, 1)

    def test_name_record(self):
        self.assertEqual(encode("abc"), word(4) + b"abc\0")


class GuardTests(unittest.TestCase):
    def test_unrecognized_inputs_and_releases(self):
        with self.assertRaisesRegex(ValueError, "Unsupported stock file"):
            check_hash("demo", b"unknown", "0" * 64)
        for target in (MU, BR145):
            with self.assertRaisesRegex(ValueError, "differs from release"):
                verify(b"unknown", target)

    def test_output_directory_and_failed_replace(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            game, out = root / "Content", root / "dist"
            with self.assertRaisesRegex(ValueError, "inside game Content"):
                write_output(game / "DLC", game, MU, b"blocked")
            path = write_output(out, game, MU, b"old")
            with patch.object(Path, "replace", side_effect=PermissionError):
                with self.assertRaises(PermissionError):
                    write_output(out, game, MU, b"new")
            self.assertEqual(path.read_bytes(), b"old")
            self.assertEqual(list(out.iterdir()), [path])
            self.assertFalse(game.exists())

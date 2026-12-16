"""Exercise the mod registry and CLI without any installed DLC."""

from contextlib import redirect_stderr, redirect_stdout
from dataclasses import replace
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from tswfix import __main__ as cli
from tswfix.build import build
from tswfix.pak import Pak
from tswfix.targets import BR145, MU, TARGETS


class TargetTests(unittest.TestCase):
    def test_release_targets(self):
        self.assertIs(TARGETS["mu"], MU)
        self.assertIs(TARGETS["br145"], BR145)
        self.assertNotIn("all", TARGETS)
        filenames = set()
        for name, target in TARGETS.items():
            with self.subTest(mod=name):
                self.assertEqual(name, target.mod)
                self.assertEqual(target.paths.keys(), target.inputs.keys())
                self.assertNotIn(target.filename.casefold(), filenames)
                filenames.add(target.filename.casefold())
                self.assertEqual(Path(target.filename).name, target.filename)
                self.assertEqual(len(bytes.fromhex(target.sha256)), 32)

    def test_build_calls_each_registered_patch_in_order(self):
        result = SimpleNamespace(header=b"H" * 256, body=b"B" * 512)
        transform = Mock(return_value=result)
        target = replace(MU, mod="sample", patch=transform)
        originals = {key: object() for key in target.paths}
        terms = {"sample": b"name"}
        with patch("tswfix.build.sources", return_value=(terms, originals)):
            pak = Pak(BytesIO(build(Path("Content"), target)))
        self.assertEqual(transform.call_args_list,
                         [call(key, originals[key], terms) for key in target.paths])
        entries = [target.registry]
        for path in target.paths.values():
            entries.extend(target.plugin + "/" + path + ext for ext in (".uasset", ".uexp"))
        self.assertEqual(list(pak.files), entries)

    def test_single_build_writes_only_requested_target(self):
        for target in (MU, BR145):
            with self.subTest(mod=target.mod), TemporaryDirectory() as tmp:
                root = Path(tmp)
                out = root / "out"
                with (patch.object(cli, "content_root", return_value=root / "Content"),
                      patch.object(cli, "build", return_value=b"sample") as make,
                      redirect_stdout(StringIO())):
                    cli.run(["build", target.mod, "--out", str(out)])
                make.assert_called_once_with(root / "Content", target)
                self.assertEqual(list(out.iterdir()), [out / target.filename])
                self.assertEqual((out / target.filename).read_bytes(), b"sample")

    def test_all_replays_only_require_receivers_for_mu(self):
        content = Path("Content")
        mu = replace(MU, replay=Mock())
        audio = replace(BR145, replay=Mock())
        with (patch.object(cli, "TARGETS", {"mu": mu, "br145": audio}),
              patch.object(cli, "content_root", return_value=content),
              patch.object(cli, "build", return_value=b"sample"),
              patch.object(cli, "unpack", side_effect=[{"lead": 1}, {"audio": 2}]),
              redirect_stdout(StringIO())):
            cli.run(["replay", "all", "--require-receivers"])
        mu.replay.assert_called_once_with(content, {"lead": 1}, True)
        audio.replay.assert_called_once_with(content, {"audio": 2}, False)

    def test_receiver_flag_rejected_before_opening_game_files(self):
        for action, name in (("build", "mu"), ("check", "br145"), ("verify", "all")):
            with self.subTest(action=action, name=name), redirect_stderr(StringIO()):
                with patch.object(cli, "content_root") as find, self.assertRaises(SystemExit) as error:
                    cli.run([action, name, "--require-receivers"])
                self.assertEqual(error.exception.code, 2)
                find.assert_not_called()

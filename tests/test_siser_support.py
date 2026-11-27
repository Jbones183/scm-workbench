import json
import tempfile
import unittest
from pathlib import Path

from scm_workbench import server


class TestSiserSupport(unittest.TestCase):
    def _make_scm_dir(self, root: Path, *, with_siser: bool) -> Path:
        scm = root / "scm"
        (scm / "assets").mkdir(parents=True)
        (scm / "assets" / "layouts.json").write_text(
            json.dumps({"card_sizes": {}, "paper_sizes": {}, "layouts": {}}),
            encoding="utf-8",
        )
        if with_siser:
            (scm / "siser_marks.py").write_text("# siser support marker\n", encoding="utf-8")
            siser_dir = scm / "cutting_templates" / "siser"
            siser_dir.mkdir(parents=True)
            (siser_dir / "siser-letter-standard-cutonly.svg").write_text("<svg/>", encoding="utf-8")
            (siser_dir / "README.md").write_text("ignore", encoding="utf-8")
        return scm

    def test_manifest_omits_siser_when_scm_lacks_support(self):
        with tempfile.TemporaryDirectory() as tmp:
            scm = self._make_scm_dir(Path(tmp), with_siser=False)
            info = {"scm": server.read_scm_info(scm, None), "extras": server.read_extras_info(None)}
            manifest = server.build_manifest(info)
            options = {
                opt["key"]: opt
                for group in manifest["create_pdf"]["groups"]
                for opt in group["options"]
            }
            reg = options["registration"]
            self.assertEqual(reg["default"], "3")
            self.assertEqual(reg["choices"], [["3", "3 marks"], ["4", "4 marks"]])
            self.assertEqual(info["scm"]["templates"]["siser"], [])

    def test_manifest_enables_siser_and_lists_svg_templates_when_supported(self):
        with tempfile.TemporaryDirectory() as tmp:
            scm = self._make_scm_dir(Path(tmp), with_siser=True)
            info = {"scm": server.read_scm_info(scm, None), "extras": server.read_extras_info(None)}
            manifest = server.build_manifest(info)
            options = {
                opt["key"]: opt
                for group in manifest["create_pdf"]["groups"]
                for opt in group["options"]
            }
            reg = options["registration"]
            self.assertEqual(reg["default"], "3")
            self.assertIn(["siser", "Siser"], reg["choices"])
            self.assertIn("4", reg["confirm_choices"])
            self.assertEqual(
                info["scm"]["templates"]["siser"],
                ["siser-letter-standard-cutonly.svg"],
            )


if __name__ == "__main__":
    unittest.main()

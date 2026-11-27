import json
import tempfile
import unittest
from pathlib import Path

from scm_workbench import server


class TestSiserSupport(unittest.TestCase):
    def test_manifest_includes_siser_registration_choice_preserving_default(self):
        info = {"scm": server.read_scm_info(None, None), "extras": server.read_extras_info(None)}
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

    def test_read_scm_info_lists_siser_svg_templates(self):
        with tempfile.TemporaryDirectory() as tmp:
            scm = Path(tmp) / "scm"
            (scm / "assets").mkdir(parents=True)
            (scm / "assets" / "layouts.json").write_text(
                json.dumps({"card_sizes": {}, "paper_sizes": {}, "layouts": {}}),
                encoding="utf-8",
            )
            siser_dir = scm / "cutting_templates" / "siser"
            siser_dir.mkdir(parents=True)
            (siser_dir / "siser-letter-standard-cutonly.svg").write_text("<svg/>", encoding="utf-8")
            (siser_dir / "README.md").write_text("ignore", encoding="utf-8")

            info = server.read_scm_info(scm, None)
            self.assertEqual(
                info["templates"]["siser"],
                ["siser-letter-standard-cutonly.svg"],
            )


if __name__ == "__main__":
    unittest.main()

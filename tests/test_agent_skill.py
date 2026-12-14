"""Regression tests for the reusable APT product publisher skill."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILL_ROOTS = (
    ROOT / ".agents" / "skills" / "apt-product-publisher",
    ROOT / ".claude" / "skills" / "apt-product-publisher",
)
REQUIRED_ASSETS = (
    Path("references/apt-release-checklist.md"),
    Path("assets/product-site-template.html"),
)


class AptProductPublisherSkillTests(unittest.TestCase):
    def test_skill_mirrors_are_identical_and_have_valid_frontmatter(self) -> None:
        canonical = SKILL_ROOTS[0]
        mirrored = SKILL_ROOTS[1]
        canonical_skill = (canonical / "SKILL.md").read_text(encoding="utf-8")
        mirrored_skill = (mirrored / "SKILL.md").read_text(encoding="utf-8")

        self.assertEqual(canonical_skill, mirrored_skill)
        self.assertTrue(canonical_skill.startswith("---\n"))
        self.assertIn("\nname: apt-product-publisher\n", canonical_skill)
        self.assertRegex(
            canonical_skill,
            re.compile(r"(?m)^description: .{1,1024}$"),
        )

        for relative_path in REQUIRED_ASSETS:
            first = (canonical / relative_path).read_text(encoding="utf-8")
            second = (mirrored / relative_path).read_text(encoding="utf-8")
            self.assertEqual(first, second)
            self.assertTrue(first.strip())

    def test_skill_covers_secure_apt_and_website_workflows(self) -> None:
        content = (SKILL_ROOTS[0] / "SKILL.md").read_text(encoding="utf-8")
        for required in (
            "sudo apt install <package-name>",
            "InRelease",
            "Release.gpg",
            "signed-by=",
            "dpkg-deb --field",
            "apt-cache policy",
            "Pull requests",
            "website",
        ):
            with self.subTest(required=required):
                self.assertIn(required, content)

        self.assertIn("trusted=yes", content)
        self.assertIn("i386", content)
        self.assertIn("legal footer", content.lower())

    def test_website_template_explains_repository_setup_before_install(self) -> None:
        template = (
            SKILL_ROOTS[0] / "assets" / "product-site-template.html"
        ).read_text(encoding="utf-8")
        self.assertIn("{{PACKAGE_NAME}}", template)
        self.assertIn("{{APT_KEY_URL}}", template)
        self.assertIn("sudo apt install {{PACKAGE_NAME}}", template)
        self.assertIn("apt-cache policy {{PACKAGE_NAME}}", template)
        self.assertIn("signed-by=", template)
        self.assertIn("trusted=yes", template)
        self.assertIn("prefers-reduced-motion", template)


if __name__ == "__main__":
    unittest.main()

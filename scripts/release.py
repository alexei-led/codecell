"""Release steps. The version lives in .claude-plugin/plugin.json and nowhere else.

python3 scripts/release.py prepare X.Y.Z   on a release branch: set the version, date `## Unreleased`
python3 scripts/release.py notes vX.Y.Z    check tag = version = changelog, print the release notes

Changes local files only. Commit, merge, tag and push stay with the maintainer.
"""

import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / ".claude-plugin/plugin.json"
CHANGELOG = ROOT / "CHANGELOG.md"
# What a user of the mod runs. A change elsewhere needs no release.
SHIPPED = [".claude-plugin", "hooks", "kernel", "skills", "types", "scripts/usage.py"]


def section(text, title):
    """The body under the `## ` heading that matches the regex `title`, or None."""
    found = re.search(rf"^## {title}$\n(.*?)(?=^## |\Z)", text, re.M | re.S)
    return found.group(1).strip() if found else None


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, check=True, stdout=subprocess.PIPE, text=True).stdout.strip()


def prepare(version):
    last = git("describe", "--tags", "--abbrev=0", "--match", "v*")
    if not git("diff", "--name-only", last, "--", *SHIPPED):
        sys.exit(f"No release needed: {', '.join(SHIPPED)} are the same as in {last}")
    changelog = CHANGELOG.read_text()
    if not section(changelog, "Unreleased"):
        sys.exit("CHANGELOG.md has no '## Unreleased' section with content")
    if section(changelog, rf"{re.escape(version)} \(.*\)") is not None:
        sys.exit(f"CHANGELOG.md already has {version}")
    today = datetime.date.today().isoformat()
    CHANGELOG.write_text(changelog.replace("## Unreleased", f"## {version} ({today})", 1))
    manifest, changed = re.subn(r'("version": ")[^"]+(")', rf"\g<1>{version}\2", MANIFEST.read_text(), count=1)
    if not changed:
        sys.exit("plugin.json has no version")
    MANIFEST.write_text(manifest)
    print(f"Set {version}. Next: make all, commit 'Release {version}', open the PR, merge,")
    print(f"then: git tag -s v{version} <merge commit> -m v{version} && git push origin v{version}")


def notes(tag):
    version = json.loads(MANIFEST.read_text())["version"]
    if tag != f"v{version}":
        sys.exit(f"tag {tag} does not match plugin.json version {version}")
    body = section(CHANGELOG.read_text(), rf"{re.escape(version)} \(\d{{4}}-\d\d-\d\d\)")
    if not body:
        sys.exit(f"CHANGELOG.md has no dated section with content for {version}")
    print(body)


STEPS = {"prepare": (prepare, r"\d+\.\d+\.\d+"), "notes": (notes, r"v\d+\.\d+\.\d+")}

if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in STEPS or not re.fullmatch(STEPS[sys.argv[1]][1], sys.argv[2]):
        sys.exit(__doc__)
    STEPS[sys.argv[1]][0](sys.argv[2])

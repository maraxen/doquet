"""Fail unless package.json and python/uv.lock carry the version in python/pyproject.toml.

Run from the repository root before a release is published. The release tag is checked against
pyproject.toml by the workflow itself; this script checks the other two version carriers.
"""

from __future__ import annotations

import json
import sys
import tomllib
from pathlib import Path


def main() -> int:
    root = Path.cwd()
    version = tomllib.loads((root / "python" / "pyproject.toml").read_text(encoding="utf-8"))[
        "project"
    ]["version"]
    problems: list[str] = []

    package_version = json.loads((root / "package.json").read_text(encoding="utf-8")).get("version")
    if package_version != version:
        problems.append(f"package.json has version {package_version!r}")

    lock = tomllib.loads((root / "python" / "uv.lock").read_text(encoding="utf-8"))
    locked = [
        pkg.get("version")
        for pkg in lock.get("package", [])
        if pkg.get("name") == "doquet"
    ]
    if not locked:
        problems.append("python/uv.lock has no doquet package entry")
    for locked_version in locked:
        if locked_version != version:
            problems.append(f"python/uv.lock has doquet version {locked_version!r}")

    if problems:
        for problem in problems:
            print(f"::error::{problem}; python/pyproject.toml says {version!r}", file=sys.stderr)
        return 1
    print(f"package.json and python/uv.lock match python/pyproject.toml ({version})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

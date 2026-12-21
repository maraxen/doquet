import hashlib
from pathlib import Path

import pytest

import doquet
from doquet.catalog import CATALOG_PATH


def test_python_copy_matches_ts_source():
    ts_copy = Path(doquet.__file__).resolve().parents[2] / "src" / "ruling" / "v2" / "catalog.json"
    if not ts_copy.is_file():
        pytest.skip("TypeScript catalog source is absent")
    assert CATALOG_PATH.read_bytes() == ts_copy.read_bytes()


def test_python_copy_sha256_pinned():
    py_dir = Path(doquet.__file__).parent / "catalog"
    py_copy = py_dir / "ruling.v1.json"
    pinned = (py_dir / "ruling.v1.sha256").read_text(encoding="utf-8").split()[0]
    assert hashlib.sha256(py_copy.read_bytes()).hexdigest() == pinned
    assert CATALOG_PATH == py_copy

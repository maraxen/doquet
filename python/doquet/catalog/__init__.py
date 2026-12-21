"""Pinned copy of the ruling catalog JSON."""

from pathlib import Path

CATALOG_PATH: Path = Path(__file__).resolve().parent / "ruling.v1.json"

__all__ = ["CATALOG_PATH"]

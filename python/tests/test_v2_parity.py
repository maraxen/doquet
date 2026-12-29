"""Parity of doquet.v2.validate with the TypeScript loader on envelope fixtures."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from doquet.v2 import validate
from doquet.v2.problems import Problem

FIXTURE_DIR = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "v2-parity"

# Extra LoadErrorCodes a refuse fixture may emit besides expect.refuse.
# Mirrors tests/v2-parity.test.ts ALLOWED_EXTRA_CODES.
ALLOWED_EXTRA_CODES: dict[str, frozenset[str]] = {
    "props-reserved-prop.json": frozenset({"bad_props"}),
}

_PREFIXES = ("env-", "tree-", "limits-", "url-", "props-", "fn-", "choice-", "blind-")


def _fixture_files() -> list[Path]:
    files = [
        path
        for path in sorted(FIXTURE_DIR.glob("*.json"))
        if path.name.startswith(_PREFIXES)
    ]
    assert files, f"no parity fixtures under {FIXTURE_DIR}"
    return files


def _is_refuse(value: object) -> bool:
    return isinstance(value, dict) and isinstance(value.get("refuse"), str)


@pytest.mark.parametrize("path", _fixture_files(), ids=lambda path: path.name)
def test_v2_parity_fixture(path: Path) -> None:
    fixture = json.loads(path.read_text(encoding="utf-8"))
    assert isinstance(fixture["name"], str)
    packet = fixture["packet"]
    problems = validate(packet)
    expect = fixture["expect"]
    if expect == "accept":
        assert problems == []
        return
    assert _is_refuse(expect)
    actual = frozenset(problem.code for problem in problems)
    expected = frozenset({expect["refuse"]}) | ALLOWED_EXTRA_CODES.get(path.name, frozenset())
    assert actual == expected


def _valid_packet(*, data_item: object) -> dict:
    return {
        "schema": "doquet/2",
        "epistemic_mode": "triage",
        "catalog": "https://github.com/maraxen/doquet/catalogs/ruling/v1",
        "a2ui_version": "1.0",
        "packet_id": "pkt-nesting",
        "items": [
            {
                "item_id": "item-1",
                "inputs_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "facets": {"deck": "review", "surface": "card"},
                "ruling": {
                    "kind": "choice",
                    "choices": [
                        {"value": "keep", "label": "Keep", "key": "y", "swipe": "right"},
                        {"value": "revise", "label": "Revise", "key": "n", "swipe": "left"},
                    ],
                    "note": "optional",
                },
                "data": {"item": data_item},
                "card": [
                    {
                        "id": "root",
                        "component": "Card",
                        "children": ["body"],
                    },
                    {"id": "body", "component": "Text", "text": "Hello"},
                ],
            }
        ],
    }


def test_nesting_too_deep_returns_problem() -> None:
    nested: dict = {"title": "A card"}
    for _ in range(10_000):
        nested = {"n": nested}
    problems = validate(_valid_packet(data_item=nested))
    assert len(problems) == 1
    assert problems[0].code == "nesting_too_deep"
    assert isinstance(problems[0], Problem)


def test_blind_fold_nfkc_key() -> None:
    packet = _valid_packet(data_item={"title": "A card", "ｓｕｂｊｅｃｔ_ｋｅｙ": "hidden"})
    packet["epistemic_mode"] = "blind"
    packet["packet_id"] = "pkt-nfkc"
    problems = validate(packet)
    assert any(problem.code == "blind_leak" for problem in problems)
    joined = "\n".join(problem.message for problem in problems)
    assert "ｓｕｂｊｅｃｔ_ｋｅｙ" in joined


_FIELDS_REQUIRED_FOR_CASES = json.loads(
    (FIXTURE_DIR.parent / "fields-required-for" / "validation.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", _FIELDS_REQUIRED_FOR_CASES, ids=lambda case: case["name"])
def test_fields_required_for(case: dict) -> None:
    packet = _valid_packet(data_item={"title": "A card"})
    packet["items"][0]["ruling"] = case["ruling"]
    problems = [
        {"code": problem.code, "path": problem.path, "message": problem.message}
        for problem in validate(packet)
    ]
    assert problems == case["errors"]


def test_fields_required_for_mixed_keys_reports_problem() -> None:
    packet = _valid_packet(data_item={"title": "A card"})
    packet["items"][0]["ruling"] = {
        "kind": "approve",
        "fields_required_for": {1: ["quote"], "approve": []},
    }
    problems = validate(packet)
    assert any(
        problem.code == "bad_ruling" and problem.path.endswith(".ruling.fields_required_for")
        for problem in problems
    )

"""Ruling helpers whose saved answers match the v1 save path."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from doquet.v2 import (
    Card,
    Choices,
    CommandPreview,
    ConflictSides,
    TagVerdicts,
    ack,
    approve,
    binary,
    card,
    choice,
    classify,
    conflict,
    item,
    packet,
    preview,
    tags,
    validate,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURE_DIR = REPO_ROOT / "fixtures" / "ruling" / "v2-helpers"
SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

KINDS = ("ack", "approve", "binary", "choice", "classify", "conflict", "preview", "tags")


def _none_paths(value: object, path: str = "$") -> list[str]:
    found: list[str] = []
    if value is None:
        found.append(path)
        return found
    if isinstance(value, dict):
        for key, nested in value.items():
            found.extend(_none_paths(nested, f"{path}.{key}"))
        return found
    if isinstance(value, list):
        for index, nested in enumerate(value):
            found.extend(_none_paths(nested, f"{path}[{index}]"))
    return found


def _write_fixture(path: Path, payload: dict) -> None:
    text = json.dumps(payload, indent=2, sort_keys=True) + "\n"
    if path.is_file() and path.read_text(encoding="utf-8") == text:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _packet_for(kind: str, ruling: dict, surface: object) -> dict:
    return packet(
        mode="triage",
        packet_id=f"pkt-v2-helper-{kind}",
        items=[
            item(
                item_id=f"{kind}-1",
                inputs_sha256=SHA,
                ruling=ruling,
                card=card(Card(children=[surface])),
                data={"item": {"title": f"{kind} helper"}},
            )
        ],
    )


def _cases() -> dict[str, dict]:
    """One fixture body per helper. expected_saved cites the v1 save producer."""
    return {
        "ack": {
            "kind": "ack",
            "v1_answer": {"kind": "ack", "actions": ["a"]},
            "ruling": ack(["a"]),
            "surface": Choices(),
            # choices.ts:58 payload {action}; v1 ack save folds note as null when empty
            # (savedAnswerOf shell-save.ts:107-111 reproduces that fold).
            "input": {"kind": "ack", "action": "a"},
            "note": None,
            "expected_saved": {"action": "a", "note": None},
        },
        "approve": {
            "kind": "approve",
            "v1_answer": {"kind": "approve", "actions": ["approve", "dismiss"]},
            "ruling": approve(["approve", "dismiss"]),
            "surface": Choices(),
            # choices.ts:61-62 approve payload is {action}.
            "input": {"kind": "approve", "action": "approve"},
            "note": None,
            "expected_saved": {"action": "approve"},
        },
        "binary": {
            "kind": "binary",
            "v1_answer": {"kind": "binary", "positive": "present", "negative": "absent"},
            "ruling": binary("present", "absent"),
            "surface": Choices(),
            # choices.ts:51-54 binary payload is {value: spec.positive}.
            "input": {"kind": "choice", "value": "present"},
            "note": None,
            "expected_saved": {"value": "present"},
        },
        "choice": {
            "kind": "choice",
            "v1_answer": None,
            "ruling": choice(
                [
                    {"value": "keep", "label": "Keep"},
                    {"value": "revise", "label": "Revise"},
                ]
            ),
            "surface": Choices(),
            # answer.ts:98 choicePayload falls back to {value} when the spec has
            # neither positive/negative nor options.
            "input": {"kind": "choice", "value": "keep"},
            "note": None,
            "expected_saved": {"value": "keep"},
        },
        "classify": {
            "kind": "classify",
            "v1_answer": {"kind": "classify", "options": ["x"]},
            "ruling": classify(["x"]),
            "surface": Choices(),
            # choices.ts:64-66 classify payload is {classification}.
            "input": {"kind": "choice", "value": "x"},
            "note": None,
            "expected_saved": {"classification": "x"},
        },
        "classify-default": {
            "kind": "classify",
            "v1_answer": {"kind": "classify"},
            "ruling": classify(),
            "surface": Choices(),
            # choices.ts:64-66 with no options uses DEFAULT_CLASSIFY_OPTIONS;
            # payload is {classification} for the first default, "fixed".
            "input": {"kind": "choice", "value": "fixed"},
            "note": None,
            "expected_saved": {"classification": "fixed"},
        },
        "conflict": {
            "kind": "conflict",
            "v1_answer": {
                "kind": "conflict_choice",
                "tags": ["claim_scope"],
                "severities": ["clear", "mild"],
            },
            "ruling": conflict(tags=["claim_scope"], severities=["clear", "mild"]),
            "surface": ConflictSides(),
            # v1 tags/conflict save is {tags: severity map}; rewrite stays separate
            # (answer.ts:109-112 tagsAnswer).
            "input": {"kind": "conflict", "tags": {"claim_scope": "clear"}},
            "note": None,
            "expected_saved": {"tags": {"claim_scope": "clear"}},
        },
        "preview": {
            "kind": "preview",
            "v1_answer": {"kind": "preview", "command": "echo synthetic"},
            "ruling": preview(command="echo synthetic", read_only=True),
            "surface": CommandPreview(),
            # answer.ts:134-135 preview records nothing; savedAnswerOf wraps a
            # non-record value as {value} (shell-save.ts:102-103).
            "input": {"kind": "preview"},
            "note": None,
            "expected_saved": {"value": None},
        },
        "tags": {
            "kind": "tags",
            "v1_answer": {
                "kind": "tags",
                "tags": ["claim_scope"],
                "severities": ["clear", "mild"],
            },
            "ruling": tags(["claim_scope"], ["clear", "mild"]),
            "surface": TagVerdicts(),
            # v1 tags save is {tags: severity map} (answer.ts:109-112).
            "input": {"kind": "tags", "tags": {"claim_scope": "clear"}},
            "note": None,
            "expected_saved": {"tags": {"claim_scope": "clear"}},
        },
    }


def test_helpers_omit_none_and_validate() -> None:
    for kind, case in _cases().items():
        ruling = case["ruling"]
        assert ruling["kind"] in {"choice", "tags", "conflict", "ack", "approve", "preview"}
        assert _none_paths(ruling) == [], kind
        built = _packet_for(kind, ruling, case["surface"])
        assert validate(built) == [], kind
        assert _none_paths(built) == [], kind


def test_write_helper_fixtures() -> None:
    for kind, case in _cases().items():
        built = _packet_for(kind, case["ruling"], case["surface"])
        fixture = {
            "kind": kind,
            "packet": built,
            "v1_answer": case["v1_answer"],
            "input": case["input"],
            "note": case["note"],
            "expected_saved": case["expected_saved"],
        }
        _write_fixture(FIXTURE_DIR / f"{kind}.json", fixture)
        loaded = json.loads((FIXTURE_DIR / f"{kind}.json").read_text(encoding="utf-8"))
        assert loaded["expected_saved"] == case["expected_saved"]
        assert validate(loaded["packet"]) == []


def test_all_eight_fixture_files_exist() -> None:
    for kind in KINDS:
        path = FIXTURE_DIR / f"{kind}.json"
        assert path.is_file(), path
        loaded = json.loads(path.read_text(encoding="utf-8"))
        assert loaded["kind"] == kind
        assert validate(loaded["packet"]) == []
    default_path = FIXTURE_DIR / "classify-default.json"
    assert default_path.is_file(), default_path
    default_loaded = json.loads(default_path.read_text(encoding="utf-8"))
    assert default_loaded["kind"] == "classify-default"
    assert default_loaded["v1_answer"] == {"kind": "classify"}
    assert default_loaded["packet"]["items"][0]["ruling"]["options"] == [
        "fixed",
        "false_positive",
        "accepted",
    ]
    assert validate(default_loaded["packet"]) == []


def test_ack_require_note_rejects_a_conflicting_note() -> None:
    required = ack(["a"], require_note=True)
    assert required["require_note"] is True
    assert required["note"] == "required"
    assert ack(["a"], require_note=True, note="required")["note"] == "required"
    assert ack(["a"], note="optional") == {"kind": "ack", "actions": ["a"], "note": "optional"}
    with pytest.raises(ValueError):
        ack(["a"], require_note=True, note="optional")
    with pytest.raises(ValueError):
        ack(["a"], require_note=True, note="none")


def test_optional_none_fields_are_omitted() -> None:
    assert "labels" not in ack(["a"])
    assert "note" not in ack(["a"])
    assert "command" not in preview()
    assert "read_only" not in preview()
    assert "swipe" not in binary("yes", "no")
    assert "labels" not in classify(["x"])
    assert "candidates" not in conflict()
    assert "note_required_for" not in ack(["a"])
    assert "note_required_for" not in approve()
    assert "note_required_for" not in choice(["keep"])
    assert "note_required_for" not in binary("yes", "no")
    assert "note_required_for" not in classify(["x"])


def test_helpers_emit_candidates_and_note_required_for() -> None:
    built = conflict(
        tags=["claim_scope"],
        severities=["clear", "mild"],
        candidates=[{"ruling_id": "r-prior", "verdicts": {"claim_scope": "clear"}}],
    )
    assert built["candidates"] == [{"ruling_id": "r-prior", "verdicts": {"claim_scope": "clear"}}]
    assert ack(["ack", "reject"], note_required_for=["reject"])["note_required_for"] == ["reject"]
    assert approve(["approve", "dismiss"], note_required_for=["dismiss"])["note_required_for"] == [
        "dismiss"
    ]
    assert choice(["keep", "revise"], note_required_for=["revise"])["note_required_for"] == ["revise"]
    assert binary("yes", "no", note_required_for=["no"])["note_required_for"] == ["no"]
    assert classify(["x"], note_required_for=["x"])["note_required_for"] == ["x"]


def test_new_helper_fixtures_validate() -> None:
    for name in (
        "conflict-candidates",
        "ack-note-required-for",
        "approve-note-required-for",
        "choice-note-required-for",
    ):
        loaded = json.loads((FIXTURE_DIR / f"{name}.json").read_text(encoding="utf-8"))
        assert validate(loaded["packet"]) == [], name


def test_ack_and_approve_emit_fields_required_for() -> None:
    assert "fields_required_for" not in ack(["ack"])
    assert "fields_required_for" not in approve()
    assert ack(["ack"], fields_required_for={"ack": ["quote"]})["fields_required_for"] == {"ack": ["quote"]}
    wanted = {"approve": ["quote", "reviewed", "candidate"], "dismiss": []}
    assert approve(fields_required_for=wanted)["fields_required_for"] == wanted

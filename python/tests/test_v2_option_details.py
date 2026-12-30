"""Option ``detail`` lines in the v2 choice helpers."""

from __future__ import annotations

import pytest

from doquet.v2 import binary, choice, classify


def _entry(ruling: dict, value: str) -> dict:
    return next(entry for entry in ruling["choices"] if entry["value"] == value)


def test_choice_keeps_detail_from_an_option_object() -> None:
    ruling = choice([{"value": "keep", "label": "Keep", "detail": "Costs 2 hours"}, "revise"])
    assert _entry(ruling, "keep")["detail"] == "Costs 2 hours"
    assert "detail" not in _entry(ruling, "revise")


def test_choice_details_mapping_sets_detail_per_option() -> None:
    ruling = choice(["keep", "revise"], details={"keep": "Costs 2 hours"})
    assert _entry(ruling, "keep")["detail"] == "Costs 2 hours"
    assert "detail" not in _entry(ruling, "revise")


def test_choice_details_without_details_leaves_packet_unchanged() -> None:
    assert choice(["keep", "revise"]) == choice(["keep", "revise"], details=None)
    assert all("detail" not in entry for entry in choice(["keep", "revise"])["choices"])


def test_choice_details_naming_no_option_raises() -> None:
    with pytest.raises(ValueError, match="ghost"):
        choice(["keep", "revise"], details={"ghost": "Nothing to attach to"})


def test_classify_details_mapping_sets_detail_per_option() -> None:
    ruling = classify(["bug", "style"], details={"style": "Cosmetic only"})
    assert _entry(ruling, "style")["detail"] == "Cosmetic only"
    assert "detail" not in _entry(ruling, "bug")
    assert ruling["options"] == ["bug", "style"]


def test_classify_details_naming_no_option_raises() -> None:
    with pytest.raises(ValueError, match="ghost"):
        classify(["bug", "style"], details={"ghost": "Nothing"})


def test_binary_details_mapping_sets_detail_per_option() -> None:
    ruling = binary("present", "absent", details={"present": "Seen in the trace"})
    assert _entry(ruling, "present")["detail"] == "Seen in the trace"
    assert "detail" not in _entry(ruling, "absent")
    assert ruling["positive"] == "present"


def test_binary_details_naming_no_option_raises() -> None:
    with pytest.raises(ValueError, match="ghost"):
        binary("present", "absent", details={"ghost": "Nothing"})


def test_choice_accepts_a_one_shot_iterable() -> None:
    ruling = choice(value for value in ["keep", "revise"])
    assert [entry["value"] for entry in ruling["choices"]] == ["keep", "revise"]

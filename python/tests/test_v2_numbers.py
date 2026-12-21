"""Python number rules for v2 props and facets: bool is not a number; NaN/Inf refused."""

from __future__ import annotations

from doquet.v2 import validate


def _packet(*, card: list[dict], facets: dict | None = None, data: dict | None = None) -> dict:
    item: dict = {
        "item_id": "item-1",
        "inputs_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "ruling": {
            "kind": "choice",
            "choices": [
                {"value": "keep", "label": "Keep", "key": "y", "swipe": "right"},
                {"value": "revise", "label": "Revise", "key": "n", "swipe": "left"},
            ],
            "note": "optional",
        },
        "data": data if data is not None else {"item": {"title": "A card"}},
        "card": card,
    }
    if facets is not None:
        item["facets"] = facets
    return {
        "schema": "doquet/2",
        "epistemic_mode": "triage",
        "catalog": "https://github.com/maraxen/doquet/catalogs/ruling/v1",
        "a2ui_version": "1.0",
        "packet_id": "pkt-numbers",
        "items": [item],
    }


def _image_card(width: object) -> list[dict]:
    return [
        {"id": "root", "component": "Card", "children": ["pic"]},
        {
            "id": "pic",
            "component": "Image",
            "src": "/pic.png",
            "alt": "A picture",
            "targetWidthPx": width,
        },
    ]


def test_bool_is_not_number() -> None:
    problems = validate(_packet(card=_image_card(True)))
    assert any(problem.code == "bad_props" for problem in problems)


def test_nan_facet_refused() -> None:
    problems = validate(
        _packet(
            card=[
                {"id": "root", "component": "Card", "children": ["body"]},
                {"id": "body", "component": "Text", "text": "Hello"},
            ],
            facets={"n": float("nan")},
        )
    )
    assert problems
    assert any(problem.code == "bad_props" for problem in problems)


def test_infinity_refused() -> None:
    problems = validate(_packet(card=_image_card(float("inf"))))
    assert any(problem.code == "bad_props" for problem in problems)
    problems_neg = validate(_packet(card=_image_card(float("-inf"))))
    assert any(problem.code == "bad_props" for problem in problems_neg)


def test_int_and_float_both_numbers() -> None:
    assert validate(_packet(card=_image_card(1))) == []
    assert validate(_packet(card=_image_card(1.5))) == []


def _codes(problems: list) -> frozenset[str]:
    return frozenset(problem.code for problem in problems)


def test_nan_in_data_refused() -> None:
    problems = validate(
        _packet(
            card=[
                {"id": "root", "component": "Card", "children": ["body"]},
                {"id": "body", "component": "Text", "text": "Hello"},
            ],
            data={"x": float("nan")},
        )
    )
    assert _codes(problems) == frozenset({"unsupported_schema"})
    assert any(problem.path == "$.items[0].data.x" for problem in problems)


def test_nan_in_metric_value_refused() -> None:
    problems = validate(
        _packet(
            card=[
                {"id": "root", "component": "Card", "children": ["metric"]},
                {"id": "metric", "component": "Metric", "label": "Count", "value": float("nan")},
            ]
        )
    )
    assert _codes(problems) == frozenset({"unsupported_schema"})
    assert any(problem.path == "$.items[0].card[1].value" for problem in problems)


def test_nan_in_call_arg_refused() -> None:
    problems = validate(
        _packet(
            card=[
                {"id": "root", "component": "Card", "children": ["reveal"]},
                {
                    "id": "reveal",
                    "component": "Reveal",
                    "when": {
                        "@call": "facetEquals",
                        "args": {"key": "n", "value": float("nan")},
                    },
                    "child": "body",
                },
                {"id": "body", "component": "Text", "text": "Hello"},
            ]
        )
    )
    assert _codes(problems) == frozenset({"unsupported_schema"})
    assert any(problem.path == "$.items[0].card[1].when.args.value" for problem in problems)


def test_nan_number_prop_stays_bad_props() -> None:
    problems = validate(_packet(card=_image_card(float("nan"))))
    assert _codes(problems) == frozenset({"bad_props"})

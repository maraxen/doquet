import json
import re
from pathlib import Path

import pytest

from doquet import (
    PacketError,
    assert_blind_safe,
    inject_packet,
    shell_dir,
    standalone_page,
)

TAG = re.compile(r'<script type="application/json" id="mrx-ruling-packet">(.*?)</script>', re.S)

CATALOG_V2 = "https://github.com/maraxen/doquet/catalogs/ruling/v1"

OLD_PACKET_REFUSAL = (
    "ruling.v1 packets are no longer supported; doquet 0.3.x is the last release "
    "that reads them. See https://github.com/maraxen/doquet#moving-from-rulingv1"
)


def _artifact_html() -> str:
    return (shell_dir("artifact") / "ruling.html").read_text(encoding="utf-8")


def _v2_item(**over):
    item = {
        "item_id": "item-1",
        "inputs_sha256": "abc123",
        "facets": {"deck": "alpha", "surface": "prose"},
        "ruling": {
            "kind": "choice",
            "choices": [
                {"value": "keep", "label": "Keep", "key": "y"},
                {"value": "revise", "label": "Revise", "key": "n"},
            ],
        },
        "data": {"item": {"title": "A synthetic card"}},
        "card": [
            {"id": "root", "component": "Card", "title": {"@path": "/item/title"}, "children": ["body"]},
            {"id": "body", "component": "Text", "text": "Hello"},
        ],
    }
    item.update(over)
    return item


def _v2_packet(*, mode="triage", item=None, **over):
    packet = {
        "schema": "doquet/2",
        "epistemic_mode": mode,
        "catalog": CATALOG_V2,
        "a2ui_version": "1.0",
        "packet_id": "pkt-shell-v2",
        "items": [item if item is not None else _v2_item()],
    }
    packet.update(over)
    return packet


def test_shell_dir_artifact_has_page_and_caps():
    d = shell_dir("artifact")
    assert (d / "ruling.html").is_file()
    assert (d / "capabilities.json").is_file()


def test_inject_replaces_placeholder_once():
    packet = _v2_packet()
    out = inject_packet(_artifact_html(), packet)
    assert out.count('id="mrx-ruling-packet"') == 1
    assert json.loads(TAG.search(out).group(1)) == packet


def test_inject_escapes_script_breakout():
    text = "</script><img src=x onerror=alert(1)>&"
    packet = _v2_packet(item=_v2_item(data={"item": {"title": text}}))
    out = inject_packet(_artifact_html(), packet)
    assert "</script><img" not in out
    assert "</script>" in out
    assert json.loads(TAG.search(out).group(1))["items"][0]["data"]["item"]["title"] == text


def test_standalone_page_is_one_document():
    out = standalone_page(_v2_packet())
    assert out.startswith("<!DOCTYPE html>")
    assert out.count('id="mrx-ruling-packet"') == 1
    assert "assets/" not in out


def test_shell_dir_rejects_unknown_target():
    with pytest.raises(ValueError):
        shell_dir("bogus")


def test_blind_clean_packet_passes():
    from pathlib import Path

    fixture = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "producers-v2" / "blind-prose.json"
    assert_blind_safe(json.loads(fixture.read_text(encoding="utf-8")))


def test_blind_refuses_forbidden_key_in_answers():
    packet = _v2_packet(
        mode="blind",
        answers={"item-1": {"answer": {"value": "keep", "verdict": "pass"}}},
    )
    with pytest.raises(PacketError, match="answers"):
        assert_blind_safe(packet)


def test_blind_refuses_missing_mode():
    packet = _v2_packet()
    del packet["epistemic_mode"]
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        assert_blind_safe(packet)
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        inject_packet(_artifact_html(), packet)


@pytest.mark.parametrize("mode", ["Blind", "bogus", "BLIND", "blind ", ""])
def test_refuses_non_canonical_mode(mode):
    packet = _v2_packet()
    packet["epistemic_mode"] = mode
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        assert_blind_safe(packet)
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        inject_packet(_artifact_html(), packet)


@pytest.mark.parametrize("bad", [{}, "", 0, False, [{"reason": "x"}]])
def test_blind_waivers_any_non_empty_or_non_list_refused(bad):
    with pytest.raises(PacketError, match="waivers"):
        assert_blind_safe(_v2_packet(mode="blind", waivers=bad))


def test_blind_waivers_none_or_empty_allowed():
    assert_blind_safe(_v2_packet(mode="blind", waivers=None))
    assert_blind_safe(_v2_packet(mode="blind", waivers=[]))


@pytest.mark.parametrize("key", ["items", "sheet_items"])
@pytest.mark.parametrize("bad", [None, "x", 3, []])
def test_blind_non_object_item_refused(key, bad):
    packet = _v2_packet(mode="blind")
    if key == "sheet_items":
        packet[key] = [{"item_id": "s1", "text": "offline figure"}, bad]
        with pytest.raises(PacketError, match=r"\$\.sheet_items\[1\]"):
            assert_blind_safe(packet)
        return
    packet[key] = [_v2_item(), bad]
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_schema_copies_match():
    import hashlib
    from pathlib import Path

    import doquet

    py_dir = Path(doquet.__file__).parent / "schema"
    ts_copy_v2 = Path(doquet.__file__).resolve().parents[2] / "src" / "ruling" / "v2" / "schema.v2.json"
    py_copy_v2 = py_dir / "ruling.v2.json"
    assert py_copy_v2.read_bytes() == ts_copy_v2.read_bytes()
    pinned_v2 = (py_dir / "ruling.v2.sha256").read_text(encoding="utf-8").split()[0]
    assert hashlib.sha256(py_copy_v2.read_bytes()).hexdigest() == pinned_v2


def test_license_copies_match():
    from pathlib import Path

    import doquet

    root = Path(doquet.__file__).resolve().parents[2]
    assert (root / "python" / "LICENSE").read_bytes() == (root / "LICENSE").read_bytes()


@pytest.mark.parametrize(
    "answers",
    [
        {"item-1": [{"packet_salt": "s"}]},
        [{"packet_salt": "s"}],
        {"packet_salt": "s"},
        {"Subject_Key": None},
    ],
)
def test_blind_refuses_identity_keys_in_every_answers_shape(answers):
    with pytest.raises(PacketError):
        assert_blind_safe(_v2_packet(mode="blind", answers=answers))


def test_blind_accepts_a_normal_saved_answer():
    assert_blind_safe(
        _v2_packet(
            mode="blind",
            answers={"item-1": {"answer": {"value": "keep", "note": "ok"}, "rewrite": None, "rev": 1}},
        )
    )


def test_inject_packet_embeds_v2_unchanged():
    packet = _v2_packet()
    out = inject_packet(_artifact_html(), packet)
    assert out.count('id="mrx-ruling-packet"') == 1
    assert json.loads(TAG.search(out).group(1)) == packet


def test_standalone_page_embeds_v2_unchanged():
    packet = _v2_packet()
    out = standalone_page(packet)
    assert out.startswith("<!DOCTYPE html>")
    assert out.count('id="mrx-ruling-packet"') == 1
    assert json.loads(TAG.search(out).group(1)) == packet


def test_blind_v2_leak_raises_packet_error_before_page():
    packet = _v2_packet(
        mode="blind",
        item=_v2_item(data={"item": {"title": "A synthetic card"}, "agent": {"suggested": "keep"}}),
    )
    with pytest.raises(PacketError):
        inject_packet(_artifact_html(), packet)
    with pytest.raises(PacketError):
        standalone_page(packet)
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_h1_blind_v2_sheet_items_subject_key_refused_before_page():
    packet = _v2_packet(
        mode="blind",
        sheet_items=[{"item_id": "s1", "text": "offline figure", "subject_key": "SECRET-SUBJECT"}],
    )
    with pytest.raises(PacketError):
        standalone_page(packet)
    with pytest.raises(PacketError):
        inject_packet(_artifact_html(), packet)


def test_m6_packet_too_large_is_refused():
    from doquet.shell import MAX_PACKET_JSON_BYTES

    packet = _v2_packet(title="x" * (MAX_PACKET_JSON_BYTES + 1))
    with pytest.raises(PacketError, match="packet_too_large"):
        inject_packet(_artifact_html(), packet)


def test_too_many_items_are_refused_on_inject():
    items = [{**_v2_item(), "item_id": f"item-{i}"} for i in range(10_001)]
    packet = _v2_packet(mode="blind", items=items)
    with pytest.raises(PacketError, match="too_many_items"):
        inject_packet(_artifact_html(), packet)
    triage = _v2_packet(mode="triage", items=items)
    with pytest.raises(PacketError, match="too_many_items"):
        inject_packet(_artifact_html(), triage)


def test_inject_refuses_v2_missing_packet_id():
    packet = _v2_packet()
    packet.pop("packet_id", None)
    with pytest.raises(PacketError) as raised:
        inject_packet(_artifact_html(), packet)
    message = str(raised.value)
    assert message.startswith("missing_packet_id: ")
    assert "problem" in message
    with pytest.raises(PacketError) as raised_page:
        standalone_page(packet)
    page_message = str(raised_page.value)
    assert page_message.startswith("missing_packet_id: ")
    assert "problem" in page_message


def test_ruling_v2_schema_path_exists():
    import doquet

    assert doquet.RULING_V2_SCHEMA_PATH.is_file()
    assert doquet.RULING_V2_SCHEMA_PATH.name == "ruling.v2.json"
    assert "RULING_V2_SCHEMA_PATH" in doquet.__all__


def _old_packet(*, mode="triage"):
    return {
        "schema_version": "ruling.v1",
        "epistemic_mode": mode,
        "packet_id": "pkt-old",
        "items": [
            {
                "item_id": "old-item",
                "client_id": "old-item",
                "show": {"text": "SECRET-OLD-ITEM-TEXT"},
                "answer": {"kind": "binary", "positive": "yes", "negative": "no"},
            }
        ],
    }


@pytest.mark.parametrize("entry", ["inject_packet", "standalone_page", "assert_blind_safe"])
def test_v1_packet_is_refused(entry):
    packet = _old_packet(mode="blind")
    with pytest.raises(PacketError) as raised:
        if entry == "inject_packet":
            inject_packet(_artifact_html(), packet)
        elif entry == "standalone_page":
            standalone_page(packet)
        else:
            assert_blind_safe(packet)
    message = str(raised.value)
    assert message == OLD_PACKET_REFUSAL
    assert "SECRET-OLD-ITEM-TEXT" not in message


def test_packet_with_no_schema_and_items_is_refused_as_old():
    packet = _old_packet(mode="blind")
    del packet["schema_version"]
    with pytest.raises(PacketError) as raised:
        assert_blind_safe(packet)
    assert str(raised.value) == OLD_PACKET_REFUSAL
    assert "SECRET-OLD-ITEM-TEXT" not in str(raised.value)


def test_schema_null_with_items_is_refused_as_old():
    packet = _old_packet(mode="blind")
    del packet["schema_version"]
    packet["schema"] = None
    with pytest.raises(PacketError) as raised:
        assert_blind_safe(packet)
    assert str(raised.value) == OLD_PACKET_REFUSAL
    assert "SECRET-OLD-ITEM-TEXT" not in str(raised.value)


@pytest.mark.parametrize("mode", ["blind", "triage"])
def test_unknown_schema_is_refused(mode):
    packet = _v2_packet(mode=mode)
    packet["schema"] = "doquet/3"
    with pytest.raises(PacketError):
        inject_packet(_artifact_html(), packet)
    with pytest.raises(PacketError):
        standalone_page(packet)
    with pytest.raises(PacketError):
        assert_blind_safe(packet)

def test_packet_size_is_measured_after_html_escaping():
    from doquet.shell import MAX_PACKET_JSON_BYTES

    # Each "<" is one byte before escaping and six after.
    packet = _v2_packet(title="<" * (MAX_PACKET_JSON_BYTES // 5))
    with pytest.raises(PacketError, match="packet_too_large"):
        inject_packet(_artifact_html(), packet)


@pytest.mark.parametrize("ch", ["\u034f", "\ufe0f", "\u3164", "\U000e0100"])
def test_forbidden_key_hidden_behind_an_invisible_character_is_refused(ch):
    item = _v2_item(data={"item": {"title": "A synthetic card", f"ver{ch}dict": "keep"}})
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


def test_fold_strips_the_shared_invisible_character_ranges():
    from doquet.shell import _DEFAULT_IGNORABLE_RANGES, fold_blind_key

    path = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "default-ignorable.json"
    shared = [
        (int(first, 16), int(last, 16))
        for first, last in json.loads(path.read_text(encoding="utf-8"))["ranges"]
    ]
    assert list(_DEFAULT_IGNORABLE_RANGES) == shared
    for first, last in shared:
        for code in range(first, last + 1):
            assert fold_blind_key(f"a{chr(code)}b") == "ab", hex(code)


@pytest.mark.parametrize("ch", ["\x00", "\u2800", " ", "\t", "\u3000"])
@pytest.mark.parametrize("shape", ["ver{ch}dict", "verdict{ch}", "{ch}verdict"])
def test_forbidden_key_disguised_by_blank_or_control_is_refused(ch, shape):
    key = shape.format(ch=ch)
    item = _v2_item(data={"item": {"title": "A synthetic card", key: "keep"}})
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


def test_fold_keeps_forbidden_and_identity_keys():
    from doquet.shell import FORBIDDEN_SHOW_KEYS, fold_blind_key

    identity = ("subject_key", "client_id_map", "packet_salt")
    for key in (*FORBIDDEN_SHOW_KEYS, *identity):
        assert fold_blind_key(key) == key


def test_fold_removes_the_shared_code_point_list():
    from doquet.shell import fold_blind_key

    path = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "blind-fold-ranges.json"
    shared = {
        code
        for first, last in json.loads(path.read_text(encoding="utf-8"))["ranges"]
        for code in range(int(first, 16), int(last, 16) + 1)
    }
    removed = {code for code in range(0x110000) if fold_blind_key(f"a{chr(code)}b") == "ab"}
    assert removed == shared


def test_fold_maps_the_shared_characters_to_plain_letters():
    import hashlib
    import re

    from doquet.shell import fold_blind_key

    path = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "blind-fold-ranges.json"
    letters = json.loads(path.read_text(encoding="utf-8"))["letters"]
    first, last = (int(code, 16) for code in letters["skip"])
    lines = []
    for code in range(0x110000):
        if first <= code <= last:
            continue
        folded = fold_blind_key(chr(code))
        if re.fullmatch("[a-z_]+", folded):
            lines.append(f"{code:x}:{folded}\n")
    assert len(lines) == letters["count"]
    assert hashlib.sha256("".join(lines).encode()).hexdigest() == letters["sha256"]


LOOSE = json.loads(
    (Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "blind-loose-names.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("key", LOOSE["forbidden"])
def test_loose_near_miss_forbidden_name_is_refused(key):
    item = _v2_item(data={"item": {"title": "A synthetic card", key: "keep"}})
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


@pytest.mark.parametrize("key", LOOSE["identity"])
def test_loose_near_miss_identity_name_is_refused(key):
    item = _v2_item(data={"item": {"title": "A synthetic card", key: "x"}})
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


@pytest.mark.parametrize("key", LOOSE["top_level"])
def test_loose_near_miss_top_level_name_is_refused(key):
    value = 1 if key == "SEED" else {"hidden": True}
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", **{key: value}))


@pytest.mark.parametrize("key", LOOSE["accepted"])
def test_loose_accepted_name_is_not_refused(key):
    item = _v2_item(data={"item": {"title": "A synthetic card", key: "keep"}})
    assert_blind_safe(_v2_packet(mode="blind", items=[item]))


@pytest.mark.parametrize("key", LOOSE["answer_exception_accepted"])
def test_loose_quote_and_note_stay_allowed_in_answers(key):
    assert_blind_safe(
        _v2_packet(mode="blind", answers={"item-1": {"answer": {"action": "ack", key: "text"}, "rev": 1}})
    )


@pytest.mark.parametrize("key", LOOSE["answer_refused"])
def test_loose_near_miss_of_quote_or_note_is_refused(key):
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(
            _v2_packet(mode="blind", answers={"item-1": {"answer": {"action": "ack", key: "text"}, "rev": 1}})
        )


def test_loose_fold_gives_the_expected_key():
    from doquet.shell import loose_blind_key

    for key, expected in LOOSE["folds"].items():
        assert loose_blind_key(key) == expected


_GOOD_ENTRY = {"answer": {"action": "ack"}, "rev": 1}


def _choice_ruling(**extra):
    ruling = {
        "kind": "choice",
        "choices": [{"value": "keep", "label": "Keep", "key": "y"}, {"value": "revise", "label": "Revise", "key": "n"}],
    }
    ruling.update(extra)
    return ruling
# (name, good value, builder(key, value) -> packet kwargs or items). Data positions in the packet.
_DATA_POSITIONS = [
    ("revs", 1, lambda k, v: {"revs": {k: v}}),
    ("answers", _GOOD_ENTRY, lambda k, v: {"answers": {k: v}}),
    ("saved_answers as an object", _GOOD_ENTRY, lambda k, v: {"saved_answers": {k: v}}),
    (
        "answer.tags",
        True,
        lambda k, v: {"answers": {"item-1": {"answer": {"action": "ack", "tags": {k: v}}, "rev": 1}}},
    ),
    (
        "ruling.labels",
        "Keep",
        lambda k, v: {"items": [_v2_item(ruling=_choice_ruling(labels={k: v}))]},
    ),
]


@pytest.mark.parametrize("name,good,build", _DATA_POSITIONS, ids=[p[0] for p in _DATA_POSITIONS])
@pytest.mark.parametrize("key", ["finding-id", "subject-key"])
def test_data_position_accepts_near_miss_names(name, good, build, key):
    assert_blind_safe(_v2_packet(mode="blind", **build(key, good)))


@pytest.mark.parametrize("key", ["answers", "saved_answers"])
def test_an_item_id_in_answers_may_equal_a_forbidden_name(key):
    assert_blind_safe(_v2_packet(mode="blind", **{key: {"source": _GOOD_ENTRY}}))


_OTHER_POSITIONS = [p for p in _DATA_POSITIONS if "answers" not in p[0]]


@pytest.mark.parametrize("name,good,build", _OTHER_POSITIONS, ids=[p[0] for p in _OTHER_POSITIONS])
def test_other_data_positions_still_refuse_an_exact_forbidden_name(name, good, build):
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", **build("source", good)))


@pytest.mark.parametrize("name,good,build", _DATA_POSITIONS, ids=[p[0] for p in _DATA_POSITIONS])
def test_below_a_data_position_the_loose_match_still_applies(name, good, build):
    value = {"answer": {"action": "ack", "x": {"suggestedLabel": 1}}, "rev": 1} if name in (
        "answers",
        "saved_answers as an object",
    ) else {"x": {"suggestedLabel": 1}}
    with pytest.raises(PacketError, match="suggestedLabel"):
        assert_blind_safe(_v2_packet(mode="blind", **build("finding-id", value)))


def test_made_up_labels_object_is_still_checked_loosely():
    item = _v2_item(data={"item": {"title": "A synthetic card", "labels": {"finding-id": 1}}})
    with pytest.raises(PacketError, match="finding-id"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


@pytest.mark.parametrize("key", ["Waivers", "waiver_s"])
def test_waivers_near_miss_with_content_is_refused(key):
    with pytest.raises(PacketError, match="blind_leak"):
        assert_blind_safe(_v2_packet(mode="blind", **{key: [{"x": 1}]}))


@pytest.mark.parametrize("extra", [{"waivers": None}, {"waivers": []}, {"Waivers": []}])
def test_waivers_null_and_empty_stay_allowed(extra):
    assert_blind_safe(_v2_packet(mode="blind", **extra))


_PREFILL_TAGS = {"kind": "tags", "tags": ["claim_scope"], "severities": ["clear", "mild"]}


@pytest.mark.parametrize("value", [{"claim_scope": "clear"}, {}, "keep"])
def test_blind_refuses_a_prefilled_verdict(value):
    item = _v2_item(ruling={**_PREFILL_TAGS, "default_verdicts": value})
    with pytest.raises(PacketError, match="blind_leak.*default_verdicts"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


@pytest.mark.parametrize("value", ["Scoped prose default.", " ", 0])
def test_blind_refuses_a_prefilled_rewrite(value):
    item = _v2_item(ruling={**_PREFILL_TAGS, "default_rewrite": value})
    with pytest.raises(PacketError, match="blind_leak.*default_rewrite"):
        assert_blind_safe(_v2_packet(mode="blind", items=[item]))


@pytest.mark.parametrize(
    "ruling",
    [
        dict(_PREFILL_TAGS),
        {**_PREFILL_TAGS, "default_verdicts": None, "default_rewrite": None},
        {**_PREFILL_TAGS, "default_rewrite": ""},
    ],
)
def test_blind_accepts_an_absent_null_or_empty_prefill(ruling):
    assert_blind_safe(_v2_packet(mode="blind", items=[_v2_item(ruling=ruling)]))


_ENTRY = {"answer": {"action": "ack"}, "rev": 1}


def _saved_shape(where, entry):
    if where == "answers":
        return {"answers": {"item-1": entry}}
    if where == "saved_answers list":
        return {"saved_answers": [{"item_id": "item-1", **entry}]}
    return {"saved_answers": {"item-1": entry}}


_SHAPES = ["answers", "saved_answers list", "saved_answers object"]


@pytest.mark.parametrize("where", _SHAPES)
@pytest.mark.parametrize("mode", ["triage", "Blind", "promoted_relayed"])
def test_blind_refuses_a_saved_answer_from_another_mode(where, mode):
    with pytest.raises(PacketError, match=r"blind_leak.*epistemic_mode"):
        assert_blind_safe(_v2_packet(mode="blind", **_saved_shape(where, {**_ENTRY, "epistemic_mode": mode})))


@pytest.mark.parametrize("where", _SHAPES)
@pytest.mark.parametrize("value", ["blind", None, "absent"], ids=["blind", "null", "absent"])
def test_blind_accepts_a_saved_answer_that_is_blind_null_or_absent(where, value):
    entry = dict(_ENTRY) if value == "absent" else {**_ENTRY, "epistemic_mode": value}
    assert_blind_safe(_v2_packet(mode="blind", **_saved_shape(where, entry)))


@pytest.mark.parametrize("where", _SHAPES)
def test_triage_keeps_a_saved_answer_with_epistemic_mode_triage(where):
    from doquet.v2 import validate

    packet = _v2_packet(mode="triage", **_saved_shape(where, {**_ENTRY, "epistemic_mode": "triage"}))
    assert validate(packet) == []


def test_triage_keeps_a_prefilled_verdict_and_rewrite():
    from doquet.v2 import validate

    item = _v2_item(
        ruling={**_PREFILL_TAGS, "default_verdicts": {"claim_scope": "clear"}, "default_rewrite": "Kept."}
    )
    assert validate(_v2_packet(mode="triage", items=[item])) == []

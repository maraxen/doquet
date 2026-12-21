import json
import re

import pytest

from doquet import (
    PacketError,
    assert_blind_safe,
    inject_packet,
    shell_dir,
    standalone_page,
)

TAG = re.compile(r'<script type="application/json" id="mrx-ruling-packet">(.*?)</script>', re.S)


def _artifact_html() -> str:
    return (shell_dir("artifact") / "ruling.html").read_text(encoding="utf-8")


def test_shell_dir_artifact_has_page_and_caps():
    d = shell_dir("artifact")
    assert (d / "ruling.html").is_file()
    assert (d / "capabilities.json").is_file()


def test_inject_replaces_placeholder_once():
    packet = {"epistemic_mode": "triage", "items": [{"item_id": "a", "show": {"text": "hello"}}]}
    out = inject_packet(_artifact_html(), packet)
    assert out.count('id="mrx-ruling-packet"') == 1
    assert json.loads(TAG.search(out).group(1)) == packet


def test_inject_escapes_script_breakout():
    text = "</script><img src=x onerror=alert(1)>&"
    packet = {"epistemic_mode": "triage", "items": [{"item_id": "x", "show": {"text": text}}]}
    out = inject_packet(_artifact_html(), packet)
    assert "</script><img" not in out
    assert "</script>" in out
    assert json.loads(TAG.search(out).group(1))["items"][0]["show"]["text"] == text


def test_blind_packet_with_forbidden_show_key_refused():
    packet = {"epistemic_mode": "blind", "items": [{"item_id": "a", "show": {"verdict": "pass"}}]}
    with pytest.raises(PacketError):
        inject_packet(_artifact_html(), packet)
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_forbidden_show_keys_match_case_insensitively():
    packet = {"epistemic_mode": "blind", "items": [{"item_id": "a", "show": {"Verdict": "pass"}}]}
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_standalone_page_is_one_document():
    out = standalone_page({"epistemic_mode": "triage", "items": []})
    assert out.startswith("<!DOCTYPE html>")
    assert out.count('id="mrx-ruling-packet"') == 1
    assert "assets/" not in out


def test_shell_dir_rejects_unknown_target():
    with pytest.raises(ValueError):
        shell_dir("bogus")


def _blind(**over):
    base = {
        "epistemic_mode": "blind",
        "items": [{"client_id": "b1", "show": {"text": "hi"}, "facets": {"deck": "d"}}],
    }
    base.update(over)
    return base


def test_blind_refuses_forbidden_key_in_answers():
    packet = _blind(answers={"c1": {"answer": {"verdict": "pass"}}})
    with pytest.raises(PacketError, match="answers"):
        assert_blind_safe(packet)


def test_blind_refuses_waivers():
    with pytest.raises(PacketError, match="waivers"):
        assert_blind_safe(_blind(waivers=[{"reason": "x"}]))
    assert_blind_safe(_blind(waivers=[]))


def test_blind_refuses_forbidden_key_in_item_answer():
    packet = _blind()
    packet["items"][0]["answer"] = {"kind": "binary", "verdict": "pass"}
    with pytest.raises(PacketError, match="items"):
        assert_blind_safe(packet)


def test_blind_refuses_forbidden_key_at_top_level():
    with pytest.raises(PacketError):
        assert_blind_safe(_blind(Verdict="x"))


def test_blind_inputs_sha256_value_not_special():
    packet = _blind()
    packet["items"][0]["inputs_sha256"] = "a" * 64
    assert_blind_safe(packet)


@pytest.mark.parametrize("key", ["Triage_Meta", "triage_meta", "Is_Probe", "SUBJECT_KEY"])
def test_blind_refuses_casefold_item_keys(key):
    packet = _blind()
    packet["items"][0][key] = {}
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


@pytest.mark.parametrize("key", ["items", "sheet_items"])
def test_blind_refuses_forbidden_keys_in_sheet_items(key):
    packet = _blind(**{key: [{"client_id": "x", "show": {"text": "t"}, "extra": {"Hint": 1}}]})
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_blind_refuses_missing_mode():
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        assert_blind_safe({"items": []})


@pytest.mark.parametrize("mode", ["Blind", "bogus", "BLIND", "blind ", ""])
def test_refuses_non_canonical_mode(mode):
    packet = {"epistemic_mode": mode, "items": [{"client_id": "x", "triage_meta": {"verdict": "v"}}]}
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        assert_blind_safe(packet)
    with pytest.raises(PacketError, match="epistemic_mode_mismatch"):
        inject_packet(_artifact_html(), packet)


def test_blind_answers_unknown_key_refused():
    with pytest.raises(PacketError, match="hint"):
        assert_blind_safe(_blind(answers={"c1": {"answer": {"kind": "x"}, "hint": "h"}}))


def test_blind_clean_packet_passes():
    from pathlib import Path

    fixture = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "blind-prose.json"
    assert_blind_safe(json.loads(fixture.read_text(encoding="utf-8")))


def test_blind_allows_triage_meta_null():
    packet = _blind()
    packet["items"][0]["triage_meta"] = None
    packet["items"][0]["Triage_Meta"] = None
    assert_blind_safe(packet)
    packet["items"][0]["Triage_Meta"] = {}
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


@pytest.mark.parametrize("bad", [{}, "", 0, False, [{"reason": "x"}]])
def test_blind_waivers_any_non_empty_or_non_list_refused(bad):
    with pytest.raises(PacketError, match="waivers"):
        assert_blind_safe(_blind(waivers=bad))


def test_blind_waivers_none_or_empty_allowed():
    assert_blind_safe(_blind(waivers=None))
    assert_blind_safe(_blind(waivers=[]))


@pytest.mark.parametrize("key", ["items", "sheet_items"])
@pytest.mark.parametrize("bad", [None, "x", 3, []])
def test_blind_non_object_item_refused(key, bad):
    good = {"client_id": "a", "show": {"text": "t"}}
    with pytest.raises(PacketError, match=r"\$\.%s\[1\] must be an object" % key):
        assert_blind_safe(_blind(**{key: [good, bad]}))


def test_schema_copies_match():
    import hashlib
    from pathlib import Path

    import doquet

    py_dir = Path(doquet.__file__).parent / "schema"
    ts_copy = Path(doquet.__file__).resolve().parents[2] / "src" / "ruling" / "schema.json"
    py_copy = py_dir / "ruling.v1.json"
    assert py_copy.read_bytes() == ts_copy.read_bytes()
    pinned = (py_dir / "ruling.v1.sha256").read_text(encoding="utf-8").split()[0]
    assert hashlib.sha256(py_copy.read_bytes()).hexdigest() == pinned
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


IDENTITY_KEYS = ["subject_key", "client_id_map", "packet_salt"]


@pytest.mark.parametrize("key", IDENTITY_KEYS)
@pytest.mark.parametrize("cased", ["lower", "upper"])
def test_blind_refuses_nested_identity_keys_in_items(key, cased):
    name = key.upper() if cased == "upper" else key
    placements = [
        {"show": {"text": "t", name: "x"}},
        {"facets": {"deck": "d", name: "x"}},
        {"answer": {"kind": "binary", name: "x"}},
        {"extra": {"deeper": [{name: "x"}]}},
        {"show": {"text": "t", name: None}},
    ]
    for placed in placements:
        item = {"client_id": "b1", "show": {"text": "hi"}, "facets": {"deck": "d"}, **placed}
        with pytest.raises(PacketError):
            assert_blind_safe(_blind(items=[item]))


@pytest.mark.parametrize("key", IDENTITY_KEYS)
def test_blind_refuses_nested_identity_keys_in_sheet_items_and_answers(key):
    sheet = {"client_id": "s1", "show": {"text": "t", key: "x"}}
    with pytest.raises(PacketError):
        assert_blind_safe(_blind(sheet_items=[sheet]))
    with pytest.raises(PacketError):
        assert_blind_safe(_blind(answers={"c1": {"answer": {"action": "ack", key: "x"}}}))


def test_blind_refuses_top_level_identity_key_on_item_with_null_value():
    with pytest.raises(PacketError):
        assert_blind_safe(_blind(items=[{"client_id": "b1", "subject_key": None}]))


def test_blind_refuses_item_without_client_or_item_id():
    with pytest.raises(PacketError, match="client_id"):
        assert_blind_safe(_blind(items=[{"show": {"text": "hi"}}]))
    with pytest.raises(PacketError, match="client_id"):
        assert_blind_safe(_blind(items=[{"client_id": "", "item_id": "", "show": {"text": "hi"}}]))


def test_blind_accepts_item_id_alone():
    assert_blind_safe(_blind(items=[{"item_id": "i1", "show": {"text": "hi"}}]))


def test_blind_clean_nested_packet_passes():
    assert_blind_safe(_blind())


@pytest.mark.parametrize(
    "answers",
    [
        {"c1": [{"packet_salt": "s"}]},
        [{"packet_salt": "s"}],
        {"packet_salt": "s"},
        {"Subject_Key": None},
    ],
)
def test_blind_refuses_identity_keys_in_every_answers_shape(answers):
    with pytest.raises(PacketError):
        assert_blind_safe(_blind(answers=answers))


def test_blind_accepts_a_normal_saved_answer():
    assert_blind_safe(
        _blind(answers={"c1": {"answer": {"action": "ack", "note": "ok"}, "rewrite": None, "rev": 1}})
    )


CATALOG_V2 = "https://github.com/maraxen/doquet/catalogs/ruling/v1"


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


def test_v1_inject_and_standalone_still_embed_unchanged():
    packet = {"epistemic_mode": "triage", "items": [{"item_id": "a", "show": {"text": "hello"}}]}
    injected = inject_packet(_artifact_html(), packet)
    assert json.loads(TAG.search(injected).group(1)) == packet
    page = standalone_page(packet)
    assert json.loads(TAG.search(page).group(1)) == packet


def test_h1_blind_v2_sheet_items_subject_key_refused_before_page():
    packet = _v2_packet(
        mode="blind",
        sheet_items=[{"item_id": "s1", "text": "offline figure", "subject_key": "SECRET-SUBJECT"}],
    )
    with pytest.raises(PacketError):
        standalone_page(packet)
    with pytest.raises(PacketError):
        inject_packet(_artifact_html(), packet)


def test_h2_v1_saved_answer_quote_is_allowed():
    packet = _blind(answers={"c1": {"answer": {"action": "ack", "quote": "verbatim", "note": "ok"}, "rev": 1}})
    assert_blind_safe(packet)


def test_m2_l1_v1_fullwidth_and_zero_width_verdict_refused():
    packet = _blind()
    packet["items"][0]["show"]["ｖｅｒｄｉｃｔ"] = "LEAKED"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)
    packet = _blind()
    packet["items"][0]["show"]["verdict\u200b"] = "LEAKED"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_m3_v1_show_suggested_refused():
    packet = _blind()
    packet["items"][0]["show"]["suggested"] = "promote"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_m6_packet_too_large_is_refused():
    from doquet.shell import MAX_PACKET_JSON_BYTES

    packet = {
        "epistemic_mode": "triage",
        "items": [],
        "title": "x" * (MAX_PACKET_JSON_BYTES + 1),
    }
    with pytest.raises(PacketError, match="packet_too_large"):
        inject_packet(_artifact_html(), packet)


def test_a2_1_v1_non_text_quote_or_note_inside_saved_answer_is_refused():
    with pytest.raises(PacketError):
        assert_blind_safe(
            _blind(answers={"c1": {"answer": {"action": "ack", "quote": {"judge_quote": "LEAK"}}, "rev": 1}})
        )
    with pytest.raises(PacketError):
        assert_blind_safe(
            _blind(answers={"c1": {"answer": {"action": "ack", "note": {"verdict": "LEAK"}}, "rev": 1}})
        )
    with pytest.raises(PacketError):
        assert_blind_safe(
            _blind(
                saved_answers=[{"item_id": "c1", "answer": {"action": "ack", "quote": {"suggested": "x"}}, "rev": 1}]
            )
        )
    assert_blind_safe(_blind(answers={"c1": {"answer": {"action": "ack", "quote": "verbatim", "note": "ok"}, "rev": 1}}))


def test_a2_2_v1_too_many_items_are_refused():
    items = [{"client_id": f"c{i}", "show": {"text": "hi"}} for i in range(10_001)]
    packet = {"epistemic_mode": "blind", "items": items}
    with pytest.raises(PacketError, match="too_many_items"):
        assert_blind_safe(packet)
    with pytest.raises(PacketError, match="too_many_items"):
        inject_packet(_artifact_html(), packet)
    triage = {"epistemic_mode": "triage", "items": items}
    with pytest.raises(PacketError, match="too_many_items"):
        inject_packet(_artifact_html(), triage)


def test_a2_4_v1_identity_keys_refused_at_any_depth_of_top_level_keys_except_items():
    with pytest.raises(PacketError):
        assert_blind_safe(_blind(meta={"subject_key": "SECRET-SUBJECT"}))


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

import pytest

from doquet.packet_v2 import check_tree, find_blind_leaks
from doquet.shell import PacketError, assert_blind_safe

CATALOG = "https://github.com/maraxen/doquet/catalogs/ruling/v1"


def _clean_item(**over):
    item = {
        "item_id": "item-1",
        "inputs_sha256": "abc123",
        "facets": {"deck": "alpha", "surface": "prose", "adapter": "plain", "feature": "tone"},
        "ruling": {
            "kind": "choice",
            "choices": [
                {"value": "promote", "label": "Promote", "key": "y"},
                {"value": "defer", "label": "Defer", "key": "h"},
            ],
        },
        "data": {"item": {"title": "A card"}},
        "card": [
            {"id": "root", "component": "Card", "title": {"@path": "/item/title"}, "children": ["body"]},
            {"id": "body", "component": "Text", "text": "Hello"},
        ],
    }
    item.update(over)
    return item


def _packet(*, mode="blind", item=None, **over):
    packet = {
        "schema": "doquet/2",
        "epistemic_mode": mode,
        "catalog": CATALOG,
        "a2ui_version": "1.0",
        "packet_id": "pkt-packet-v2",
        "items": [item if item is not None else _clean_item()],
    }
    packet.update(over)
    return packet


def _leaky_item():
    return _clean_item(
        facets={
            "deck": "alpha",
            "severity": "high",
            "date": "2026-06-14",
            "prediction": "promote",
        },
        data={
            "item": {"title": "A card", "prediction": "promote"},
            "agent": {"suggested": "promote"},
        },
        card=[
            {"id": "root", "component": "Card", "children": ["sugg", "reveal"]},
            {
                "id": "sugg",
                "component": "Suggestion",
                "value": {"@path": "/agent/suggested"},
                "text": "Agent suggests promote",
            },
            {
                "id": "reveal",
                "component": "Reveal",
                "when": {
                    "@call": "and",
                    "args": {
                        "x": {"@path": "/agent/x"},
                        "values": [
                            {"@call": "agreesWithSuggestion"},
                            {"@call": "isRuledAs", "args": {"value": "promote"}},
                        ],
                    },
                },
                "child": "body",
            },
            {"id": "body", "component": "Text", "text": "Hello"},
        ],
    )


def _assert_leak(packet, path, offender):
    leaks = find_blind_leaks(packet)
    assert leaks, "expected at least one blind leak"
    joined = "\n".join(leaks)
    assert path in joined
    assert offender.lower() in joined.lower()
    with pytest.raises(PacketError, match=offender):
        assert_blind_safe(packet)


def test_clean_blind_packet_passes():
    packet = _packet()
    assert find_blind_leaks(packet) == []
    assert check_tree(packet["items"][0]) == []
    assert_blind_safe(packet)


def test_non_empty_agent_is_refused():
    packet = _packet(item=_clean_item(data={"item": {"title": "A card"}, "agent": {"suggested": "promote"}}))
    _assert_leak(packet, "$.items[0].data.agent", "agent")


def test_suggestion_node_is_refused():
    packet = _packet(
        item=_clean_item(
            card=[
                {"id": "root", "component": "Card", "children": ["sugg"]},
                {
                    "id": "sugg",
                    "component": "Suggestion",
                    "value": "promote",
                    "text": "Agent suggests promote",
                },
            ]
        )
    )
    _assert_leak(packet, "$.items[0].card[1]", "Suggestion")


def test_agrees_with_suggestion_call_is_refused():
    packet = _packet(
        item=_clean_item(
            card=[
                {
                    "id": "root",
                    "component": "Reveal",
                    "when": {"@call": "agreesWithSuggestion"},
                    "child": "body",
                },
                {"id": "body", "component": "Text", "text": "Hello"},
            ]
        )
    )
    _assert_leak(packet, "$.items[0].card[0].when", "agreesWithSuggestion")


def test_is_ruled_as_call_is_refused():
    packet = _packet(
        item=_clean_item(
            card=[
                {
                    "id": "root",
                    "component": "Reveal",
                    "when": {"@call": "isRuledAs", "args": {"value": "promote"}},
                    "child": "body",
                },
                {"id": "body", "component": "Text", "text": "Hello"},
            ]
        )
    )
    _assert_leak(packet, "$.items[0].card[0].when", "isRuledAs")


def test_agent_binding_nested_in_reveal_when_args_is_refused():
    packet = _packet(
        item=_clean_item(
                card=[
                    {"id": "root", "component": "Card", "children": ["reveal"]},
                    {"id": "body", "component": "Text", "text": "Hello"},
                    {
                        "id": "reveal",
                        "component": "Reveal",
                        "when": {
                            "@call": "and",
                            "args": {"x": {"@path": "/agent/x"}, "values": [True, True]},
                        },
                        "child": "body",
                    },
                ]
        )
    )
    _assert_leak(packet, "$.items[0].card[2].when.args.x", "/agent/x")


def test_facet_key_outside_blind_facets_is_refused():
    packet = _packet(
        item=_clean_item(
            facets={
                "deck": "alpha",
                "surface": "prose",
                "adapter": "plain",
                "feature": "tone",
                "severity": "high",
            }
        )
    )
    _assert_leak(packet, "$.items[0].facets.severity", "severity")


def test_forbidden_key_under_item_is_refused():
    packet = _packet(item=_clean_item(data={"item": {"title": "A card", "prediction": "promote"}}))
    _assert_leak(packet, "$.items[0].data.item.prediction", "prediction")


def test_forbidden_key_under_facets_is_refused():
    packet = _packet(item=_clean_item(facets={"deck": "alpha", "prediction": "promote"}))
    _assert_leak(packet, "$.items[0].facets.prediction", "prediction")


def test_non_identity_facet_key_is_refused():
    packet = _packet(
        item=_clean_item(
            facets={
                "deck": "alpha",
                "surface": "prose",
                "adapter": "plain",
                "feature": "tone",
                "date": "2026-06-14",
            }
        )
    )
    _assert_leak(packet, "$.items[0].facets.date", "date")


def test_nested_forbidden_key_under_item_is_case_insensitive():
    packet = _packet(item=_clean_item(data={"item": {"title": "A card", "nested": {"Prediction": "promote"}}}))
    _assert_leak(packet, "$.items[0].data.item.nested.Prediction", "Prediction")


def test_identity_key_anywhere_in_blind_item_is_refused():
    packet = _packet(item=_clean_item(data={"item": {"title": "A card", "extra": {"subject_key": "hidden"}}}))
    _assert_leak(packet, "$.items[0].data.item.extra.subject_key", "subject_key")


def test_absent_null_and_empty_agent_are_allowed():
    assert find_blind_leaks(_packet(item=_clean_item(data={"item": {"title": "A card"}}))) == []
    assert find_blind_leaks(_packet(item=_clean_item(data={"item": {"title": "A card"}, "agent": None}))) == []
    empty = _packet(item=_clean_item(data={"item": {"title": "A card"}, "agent": {}}))
    assert find_blind_leaks(empty) == []
    assert_blind_safe(empty)


def test_triage_packet_holding_every_leak_passes():
    packet = _packet(mode="triage", item=_leaky_item())
    assert check_tree(packet["items"][0]) == []
    assert_blind_safe(packet)


def test_check_tree_duplicate_id():
    item = _clean_item(
        card=[
            {"id": "root", "component": "Card", "children": ["body"]},
            {"id": "body", "component": "Text", "text": "one"},
            {"id": "body", "component": "Text", "text": "two"},
        ]
    )
    errors = check_tree(item)
    assert any("duplicate_id" in err for err in errors)
    with pytest.raises(PacketError, match="duplicate_id"):
        assert_blind_safe(_packet(item=item))


def test_check_tree_missing_root():
    item = _clean_item(card=[{"id": "body", "component": "Text", "text": "Hello"}])
    errors = check_tree(item)
    assert any("missing_root" in err for err in errors)
    with pytest.raises(PacketError, match="missing_root"):
        assert_blind_safe(_packet(item=item))


def test_check_tree_dangling_children():
    item = _clean_item(card=[{"id": "root", "component": "Card", "children": ["ghost"]}])
    errors = check_tree(item)
    assert any("dangling_child" in err for err in errors)
    with pytest.raises(PacketError, match="dangling_child"):
        assert_blind_safe(_packet(item=item))


def test_check_tree_dangling_child():
    item = _clean_item(card=[{"id": "root", "component": "Reveal", "when": True, "child": "missing-child"}])
    errors = check_tree(item)
    assert any("dangling_child" in err for err in errors)


def test_check_tree_dangling_component_id_form():
    item = _clean_item(
        card=[{"id": "root", "component": "Card", "children": {"componentId": "ghost"}}]
    )
    errors = check_tree(item)
    assert any("dangling_child" in err for err in errors)


def test_check_tree_cycle():
    item = _clean_item(
        card=[
            {"id": "root", "component": "Card", "children": ["loop"]},
            {"id": "loop", "component": "Column", "children": ["root"]},
        ]
    )
    errors = check_tree(item)
    assert any("cycle" in err for err in errors)
    with pytest.raises(PacketError, match="cycle"):
        assert_blind_safe(_packet(mode="triage", item=item))


@pytest.mark.parametrize(
    "item",
    [None, 5, "x", [], {"card": None}, {"card": [None]}, {"card": [{}]}, {"card": "nope"}],
)
def test_check_tree_malformed_item_returns_list(item):
    errors = check_tree(item)
    assert isinstance(errors, list)


@pytest.mark.parametrize(
    "packet",
    [
        None,
        [],
        5,
        {"schema": "doquet/2"},
        {"schema": "doquet/2", "epistemic_mode": "blind", "items": None},
        {"schema": "doquet/2", "epistemic_mode": "blind", "items": [None, 5, "x", []]},
        {"schema": "doquet/2", "epistemic_mode": "blind", "items": [{"data": "nope", "card": "nope"}]},
    ],
)
def test_find_blind_leaks_malformed_packet_returns_list(packet):
    leaks = find_blind_leaks(packet)
    assert isinstance(leaks, list)


def test_assert_blind_safe_v2_malformed_raises_packet_error_only():
    packet = {
        "schema": "doquet/2",
        "epistemic_mode": "blind",
        "items": [None, {"card": "nope"}, {"card": [None]}],
    }
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_sibling_data_key_with_binding_is_refused():
    packet = _packet(
        item=_clean_item(
            data={"item": {}, "agent": {}, "hint": {"prediction": "promote"}},
            card=[
                {
                    "id": "root",
                    "component": "Card",
                    "title": {"@path": "/hint/prediction"},
                    "children": ["body"],
                },
                {"id": "body", "component": "Text", "text": "Hello"},
            ],
        )
    )
    _assert_leak(packet, "$.items[0].data.hint", "hint")
    leaks = find_blind_leaks(packet)
    assert any("$.items[0].card[0].title" in leak for leak in leaks)


def test_hint_binding_is_refused():
    packet = _packet(
        item=_clean_item(
            card=[
                {"id": "root", "component": "Card", "title": {"@path": "/hint/x"}, "children": ["body"]},
                {"id": "body", "component": "Text", "text": "Hello"},
            ]
        )
    )
    _assert_leak(packet, "$.items[0].card[0].title", "/hint/x")


@pytest.mark.parametrize("pointer", ["", "/"])
def test_empty_and_slash_bindings_are_refused(pointer):
    packet = _packet(
        item=_clean_item(
            card=[
                {"id": "root", "component": "Card", "title": {"@path": pointer}, "children": ["body"]},
                {"id": "body", "component": "Text", "text": "Hello"},
            ]
        )
    )
    leaks = find_blind_leaks(packet)
    assert leaks, "expected at least one blind leak"
    joined = "\n".join(leaks)
    assert "$.items[0].card[0].title" in joined
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_agent_slash_binding_is_refused():
    packet = _packet(
        item=_clean_item(
            card=[
                {"id": "root", "component": "Card", "title": {"@path": "/agent/"}, "children": ["body"]},
                {"id": "body", "component": "Text", "text": "Hello"},
            ]
        )
    )
    _assert_leak(packet, "$.items[0].card[0].title", "/agent/")


def test_ruling_mode_and_facets_bindings_are_allowed_in_blind():
    packet = _packet(
        item=_clean_item(
            card=[
                {
                    "id": "root",
                    "component": "Card",
                    "title": {"@path": "/ruling/status"},
                    "children": ["mode", "deck"],
                },
                {"id": "mode", "component": "Text", "text": {"@path": "/mode"}},
                {"id": "deck", "component": "Text", "text": {"@path": "/facets/deck"}},
            ]
        )
    )
    assert find_blind_leaks(packet) == []
    assert_blind_safe(packet)


def test_nfkc_and_uppercase_forbidden_keys_are_refused():
    long_s = _packet(item=_clean_item(data={"item": {"title": "A card", "ſuggestion": "promote"}}))
    _assert_leak(long_s, "$.items[0].data.item.ſuggestion", "ſuggestion")
    upper = _packet(item=_clean_item(data={"item": {"title": "A card", "PREDICTION": "promote"}}))
    _assert_leak(upper, "$.items[0].data.item.PREDICTION", "PREDICTION")


@pytest.mark.parametrize("key", ["seed", "client_id_map", "packet_salt"])
def test_top_level_identity_keys_are_refused_in_blind_v2(key):
    packet = _packet(**{key: 1 if key == "seed" else {"hidden": True}})
    _assert_leak(packet, f"$.{key}", key)


def _reviewer_probe():
    item = _clean_item(
        triage_meta={"suggestion": "keep it", "predicted": "keep"},
        prediction="keep",
        ruling={
            "kind": "choice",
            "choices": [
                {"value": "promote", "label": "Promote", "key": "y"},
                {"value": "defer", "label": "Defer", "key": "h"},
            ],
            "suggested_value": "keep",
        },
    )
    return _packet(item=item, suggestion="keep it", waivers=[{"code": "W1", "reason": "keep it"}])


def test_reviewer_probe_packet_is_refused():
    packet = _reviewer_probe()
    leaks = find_blind_leaks(packet)
    assert leaks, "expected the reviewer probe to leak"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_item_prediction_outside_card_is_refused():
    packet = _packet(item=_clean_item(prediction="keep"))
    _assert_leak(packet, "$.items[0].prediction", "prediction")


def test_item_triage_meta_is_refused():
    packet = _packet(item=_clean_item(triage_meta={"suggestion": "keep it", "predicted": "keep"}))
    _assert_leak(packet, "$.items[0].triage_meta", "triage_meta")


def test_ruling_suggested_value_is_refused():
    item = _clean_item()
    item["ruling"] = {**item["ruling"], "suggested_value": "keep"}
    packet = _packet(item=item)
    _assert_leak(packet, "$.items[0].ruling.suggested_value", "suggested_value")


def test_ruling_candidates_is_refused():
    item = _clean_item()
    item["ruling"] = {**item["ruling"], "candidates": [{"figure_id": "f1"}]}
    packet = _packet(item=item)
    _assert_leak(packet, "$.items[0].ruling.candidates", "candidates")


def test_top_level_suggestion_is_refused():
    packet = _packet(suggestion="keep it")
    _assert_leak(packet, "$.suggestion", "suggestion")


def test_non_empty_waivers_are_refused():
    packet = _packet(waivers=[{"code": "W1"}])
    leaks = find_blind_leaks(packet)
    assert leaks, "expected non-empty waivers to leak"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_empty_waivers_are_allowed():
    packet = _packet(waivers=[])
    assert find_blind_leaks(packet) == []
    assert_blind_safe(packet)


def test_answers_unknown_entry_key_is_refused():
    packet = _packet(answers={"item-1": {"answer": {"value": "promote"}, "hint": "nope"}})
    leaks = find_blind_leaks(packet)
    assert leaks, "expected unknown answer key to leak"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_saved_answers_unknown_entry_key_is_refused():
    packet = _packet(saved_answers=[{"item_id": "item-1", "answer": {"value": "promote"}, "hint": "nope"}])
    leaks = find_blind_leaks(packet)
    assert leaks, "expected unknown saved_answers key to leak"
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_v2_missing_epistemic_mode_is_packet_error():
    packet = _packet()
    del packet["epistemic_mode"]
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


@pytest.mark.parametrize("mode", ["Blind", "bogus", "BLIND", ""])
def test_v2_invalid_epistemic_mode_is_packet_error(mode):
    packet = _packet()
    packet["epistemic_mode"] = mode
    with pytest.raises(PacketError):
        assert_blind_safe(packet)


def test_deep_nesting_under_data_item_is_packet_error():
    nested: dict = {"title": "A card"}
    for _ in range(5000):
        nested = {"n": nested}
    packet = _packet(item=_clean_item(data={"item": nested}))
    leaks = find_blind_leaks(packet)
    assert isinstance(leaks, list)
    assert any("nesting too deep" in leak for leak in leaks)
    with pytest.raises(PacketError, match="nesting too deep"):
        assert_blind_safe(packet)
    tree_errors = check_tree(packet["items"][0])
    assert isinstance(tree_errors, list)


def test_h1_sheet_items_identity_and_extra_keys_are_refused():
    for extra in (
        {"subject_key": "SECRET-SUBJECT"},
        {"client_id_map": {"a": "b"}},
        {"packet_salt": "salt"},
        {"SUBJECT_KEY": "SECRET"},
        {"suggestion": "keep"},
        {"note": "extra"},
    ):
        packet = _packet(sheet_items=[{"item_id": "s1", "text": "offline", **extra}])
        leaks = find_blind_leaks(packet)
        assert leaks, extra
        with pytest.raises(PacketError):
            assert_blind_safe(packet)
    clean = _packet(sheet_items=[{"item_id": "s1", "text": "offline figure"}])
    assert find_blind_leaks(clean) == []
    assert_blind_safe(clean)


def test_h2_reviewer_quote_inside_saved_answers_is_allowed():
    packet = _packet(answers={"item-1": {"answer": {"action": "ack", "quote": "verbatim", "note": "ok"}, "rev": 1}})
    assert find_blind_leaks(packet) == []
    assert_blind_safe(packet)
    saved = _packet(saved_answers=[{"item_id": "item-1", "answer": {"action": "ack", "quote": "verbatim"}, "rev": 1}])
    assert find_blind_leaks(saved) == []
    assert_blind_safe(saved)
    leaked = _packet(item=_clean_item(data={"item": {"title": "A card", "quote": "judge said keep"}}))
    _assert_leak(leaked, "$.items[0].data.item.quote", "quote")


def test_m2_l1_fullwidth_and_zero_width_forbidden_keys_are_refused():
    fullwidth = _packet(item=_clean_item(data={"item": {"title": "A card", "ｖｅｒｄｉｃｔ": "keep"}}))
    _assert_leak(fullwidth, "$.items[0].data.item.ｖｅｒｄｉｃｔ", "ｖｅｒｄｉｃｔ")
    zw = _packet(item=_clean_item(data={"item": {"title": "A card", "verdict\u200b": "keep"}}))
    leaks = find_blind_leaks(zw)
    assert leaks
    with pytest.raises(PacketError):
        assert_blind_safe(zw)


def test_m3_item_suggested_is_refused():
    packet = _packet(
        item=_clean_item(
            data={"item": {"title": "A card", "suggested": "promote"}},
            card=[
                {"id": "root", "component": "Card", "title": {"@path": "/item/title"}, "children": ["body"]},
                {"id": "body", "component": "Text", "text": {"@path": "/item/suggested"}},
            ],
        )
    )
    _assert_leak(packet, "$.items[0].data.item.suggested", "suggested")


def test_m5_diamond_dag_is_shared_child():
    item = _clean_item(
        card=[
            {"id": "root", "component": "Card", "children": ["a0", "b0"]},
            {"id": "a0", "component": "Column", "children": ["leaf"]},
            {"id": "b0", "component": "Column", "children": ["leaf"]},
            {"id": "leaf", "component": "Text", "text": "x"},
        ]
    )
    errors = check_tree(item)
    assert any("shared_child" in err for err in errors)
    with pytest.raises(PacketError, match="shared_child"):
        assert_blind_safe(_packet(mode="triage", item=item))


def test_m6_too_many_items_and_nodes_are_refused():
    item = _clean_item()
    packet = _packet(mode="triage", items=[{**item, "item_id": f"item-{i}"} for i in range(10_001)])
    with pytest.raises(PacketError, match="too_many_items"):
        assert_blind_safe(packet)
    nodes = [{"id": f"n{i}", "component": "Text", "text": "x"} for i in range(1000)]
    fat = _clean_item(card=[{"id": "root", "component": "Card", "children": ["n0"]}, *nodes])
    errors = check_tree(fat)
    assert any("too_many_nodes" in err for err in errors)


def test_a2_1_non_text_quote_or_note_inside_saved_answer_is_refused():
    quote_object = _packet(
        answers={"item-1": {"answer": {"action": "ack", "quote": {"judge_quote": "LEAK"}}, "rev": 1}}
    )
    assert find_blind_leaks(quote_object)
    with pytest.raises(PacketError):
        assert_blind_safe(quote_object)

    note_object = _packet(
        answers={"item-1": {"answer": {"action": "ack", "note": {"verdict": "LEAK"}}, "rev": 1}}
    )
    assert find_blind_leaks(note_object)
    with pytest.raises(PacketError):
        assert_blind_safe(note_object)

    saved_quote_object = _packet(
        saved_answers=[{"item_id": "item-1", "answer": {"action": "ack", "quote": {"suggested": "x"}}, "rev": 1}]
    )
    assert find_blind_leaks(saved_quote_object)
    with pytest.raises(PacketError):
        assert_blind_safe(saved_quote_object)

    text_ok = _packet(answers={"item-1": {"answer": {"action": "ack", "quote": "verbatim", "note": "ok"}, "rev": 1}})
    assert find_blind_leaks(text_ok) == []
    assert_blind_safe(text_ok)


def test_a2_4_identity_keys_refused_at_any_depth_of_top_level_keys_except_items():
    packet = _packet(meta={"subject_key": "SECRET-SUBJECT"})
    _assert_leak(packet, "$.meta.subject_key", "subject_key")


def _item_with_identity(location, key, value):
    item = _clean_item()
    if location == "data.item":
        item["data"] = {"item": {"title": "A card", key: value}}
        path = f"$.items[0].data.item.{key}"
    elif location == "data.item.nested":
        item["data"] = {"item": {"title": "A card", "nested": {key: value}}}
        path = f"$.items[0].data.item.nested.{key}"
    else:
        item[key] = value
        path = f"$.items[0].{key}"
    return item, path


@pytest.mark.parametrize("key", ["subject_key", "client_id_map", "packet_salt", "SUBJECT_KEY", "CLIENT_ID_MAP", "PACKET_SALT"])
@pytest.mark.parametrize("location", ["data.item", "data.item.nested", "item"])
@pytest.mark.parametrize("value", ["hidden", None])
def test_identity_keys_in_blind_items_are_refused(key, location, value):
    item, path = _item_with_identity(location, key, value)
    packet = _packet(item=item)
    with pytest.raises(PacketError) as raised:
        assert_blind_safe(packet)
    assert path in str(raised.value)


@pytest.mark.parametrize("key", ["Is_Probe", "Triage_Meta"])
def test_item_forbidden_key_casings_are_refused(key):
    packet = _packet(item=_clean_item(**{key: True if key == "Is_Probe" else {"suggestion": "keep"}}))
    with pytest.raises(PacketError) as raised:
        assert_blind_safe(packet)
    assert f"$.items[0].{key}" in str(raised.value)


def test_item_without_item_id_is_refused():
    item = _clean_item()
    del item["item_id"]
    packet = _packet(item=item)
    with pytest.raises(PacketError) as raised:
        assert_blind_safe(packet)
    assert "$.items[0]" in str(raised.value)
    assert "item_id" in str(raised.value)


def test_item_with_empty_item_id_is_refused():
    packet = _packet(item=_clean_item(item_id=""))
    with pytest.raises(PacketError) as raised:
        assert_blind_safe(packet)
    assert "$.items[0]" in str(raised.value)
    assert "item_id" in str(raised.value)

def test_over_a_size_limit_only_the_limit_is_reported():
    from doquet.v2 import validate

    packet = _packet(mode="blind", items=[{"item_id": "", "card": "not a card"}] * 10_001)
    assert [problem.code for problem in validate(packet)] == ["too_many_items"]
    fat = _clean_item(card=[{"id": "same", "component": "Nope"}] * 1_001)
    assert [err.split(":", 1)[0] for err in check_tree(fat)] == ["too_many_nodes"]
    assert [problem.code for problem in validate(_packet(mode="triage", item=fat))] == ["too_many_nodes"]

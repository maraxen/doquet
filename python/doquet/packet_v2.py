"""Structural and blind-isolation checks for doquet/2 packets."""

from __future__ import annotations

from typing import Any

from doquet.shell import (
    MAX_CARD_NODES_PER_ITEM,
    MAX_PACKET_ITEMS,
    FORBIDDEN_NAMES as _FORBIDDEN,
    _BLIND_IDENTITY_NAMES,
    fold_blind_key,
    name_hit,
    name_set,
)

_BLIND_FACET_KEYS = frozenset({"deck", "surface", "adapter", "feature"})
_BLIND_CALLS = frozenset({"agreesWithSuggestion", "isRuledAs"})
_BLIND_DATA_ROOTS = frozenset({"item", "agent"})
_BLIND_TOP_LEVEL_NAMES = name_set(["seed", "client_id_map", "packet_salt"])
# `waivers` follows the loose match: a near miss with content is refused too.
_WAIVERS_NAME = name_set(["waivers"])
_BLIND_ANSWER_ENTRY_KEYS = frozenset(
    {"answer", "rewrite", "ruled_at", "rev", "epistemic_mode", "skipped", "ruling_id"}
)
_BLIND_SAVED_ANSWER_ENTRY_KEYS = _BLIND_ANSWER_ENTRY_KEYS | frozenset({"item_id", "client_id"})
_NESTING_TOO_DEEP = "nesting too deep"
_REVIEWER_ANSWER_KEYS = frozenset({"quote", "note"})
_SHEET_ITEM_KEYS = frozenset({"item_id", "text"})


def prefilled_answer_keys(ruling: dict[str, Any]) -> list[str]:
    """The fields of a blind item's ruling that would select a verdict or rewrite when the page opens.

    ``default_verdicts`` is refused when it is present at all, an empty object included, because the
    page reads an empty one as "fine". ``default_rewrite`` is refused only when it has text. Null and
    absent are allowed. Mirrors prefilledAnswerKeys in src/ruling/blind-filter.ts.
    """
    keys: list[str] = []
    if ruling.get("default_verdicts") is not None:
        keys.append("default_verdicts")
    if ruling.get("default_rewrite") not in (None, ""):
        keys.append("default_rewrite")
    return keys


def _is_dict(value: Any) -> bool:
    return isinstance(value, dict)


def _child_refs(component: dict[str, Any]) -> list[tuple[str, str]]:
    refs: list[tuple[str, str]] = []
    child = component.get("child")
    if isinstance(child, str):
        refs.append((child, "child"))
    children = component.get("children")
    if isinstance(children, list):
        for entry in children:
            if isinstance(entry, str):
                refs.append((entry, "children"))
    elif isinstance(children, dict) and isinstance(children.get("componentId"), str):
        refs.append((children["componentId"], "children"))
    return refs


def _check_tree(item: Any) -> list[str]:
    errors: list[str] = []
    if not _is_dict(item):
        return ["missing_root: item must be an object with a card array"]
    card = item.get("card")
    if not isinstance(card, list):
        return ['missing_root: card must be an array with root id "root"']
    if len(card) > MAX_CARD_NODES_PER_ITEM:
        return [f"too_many_nodes: card has {len(card)} nodes; at most {MAX_CARD_NODES_PER_ITEM} are allowed"]

    seen: dict[str, int] = {}
    nodes: list[tuple[int, str, dict[str, Any]]] = []
    for index, entry in enumerate(card):
        path = f"card[{index}]"
        if not _is_dict(entry) or not isinstance(entry.get("id"), str) or not isinstance(entry.get("component"), str):
            errors.append(f"missing_root: card component at {path} must have string id and component")
            continue
        entry_id = entry["id"]
        previous = seen.get(entry_id)
        if previous is not None:
            errors.append(
                f'duplicate_id: Duplicate component id "{entry_id}" at {path} (also at card[{previous}])'
            )
        else:
            seen[entry_id] = index
        nodes.append((index, entry_id, entry))

    if "root" not in seen:
        errors.append('missing_root: Card tree is missing required root id "root"')

    ids = set(seen)
    adjacency: dict[str, list[str]] = {}
    child_refs: dict[str, int] = {}
    for index, node_id, component in nodes:
        nxt: list[str] = []
        for ref_id, prop in _child_refs(component):
            child_refs[ref_id] = child_refs.get(ref_id, 0) + 1
            if child_refs[ref_id] > 1:
                errors.append(
                    f'shared_child: Component id "{ref_id}" is referenced as a child more than once'
                )
            if ref_id not in ids:
                errors.append(
                    f'dangling_child: Component "{node_id}" {prop} references missing id "{ref_id}"'
                )
            else:
                nxt.append(ref_id)
        adjacency[node_id] = adjacency.get(node_id, []) + nxt

    white, gray, black = 0, 1, 2
    color = {node_id: white for node_id in ids}

    def visit(node_id: str) -> None:
        color[node_id] = gray
        for child_id in adjacency.get(node_id, []):
            state = color.get(child_id, white)
            if state == gray:
                errors.append(f'cycle: Card tree has a cycle involving component id "{child_id}"')
                continue
            if state == white:
                visit(child_id)
        color[node_id] = black

    if "root" in ids:
        visit("root")
    for node_id in ids:
        if color.get(node_id, white) == white:
            visit(node_id)
    return errors


def check_tree(item: Any) -> list[str]:
    """Return structural problems in one v2 item's card tree.

    Codes match the TypeScript loader: duplicate_id, missing_root,
    dangling_child, cycle, shared_child, too_many_nodes. Malformed JSON-shaped
    input yields messages and never raises. RecursionError is converted to a
    nesting error.
    """
    try:
        return _check_tree(item)
    except RecursionError:
        return [f"{_NESTING_TOO_DEEP}: card tree nesting too deep"]


def _scan_keys(
    value: Any,
    path: str,
    names: Any,
    label: str,
    data: set[int],
    errors: list[str],
) -> None:
    """Every key of every object below ``value`` that names an entry of ``names``. A key of a data
    object (see ``exact_key_objects``) is compared exactly; any other key loosely."""
    if isinstance(value, list):
        for index, entry in enumerate(value):
            _scan_keys(entry, f"{path}[{index}]", names, label, data, errors)
        return
    if not _is_dict(value):
        return
    for key, nested in value.items():
        name = str(key)
        child_path = f"{path}.{name}"
        if name_hit(names, value, name, data):
            errors.append(f'blind_leak: {child_path} refuses {label} key "{name}"')
        _scan_keys(nested, child_path, names, label, data, errors)


def _is_allowed_blind_path(pointer: str) -> bool:
    if pointer == "/item" or pointer.startswith("/item/"):
        return True
    if pointer == "/ruling" or pointer.startswith("/ruling/"):
        return True
    if pointer == "/mode":
        return True
    if pointer == "/facets" or pointer.startswith("/facets/"):
        return True
    return False


def _walk_card_value(value: Any, path: str, errors: list[str]) -> None:
    if _is_dict(value) and isinstance(value.get("@path"), str):
        pointer = value["@path"]
        if not _is_allowed_blind_path(pointer):
            errors.append(f'blind_leak: {path} refuses binding "{pointer}"')
    if _is_dict(value) and isinstance(value.get("@call"), str):
        name = value["@call"]
        if name in _BLIND_CALLS:
            errors.append(f'blind_leak: {path} refuses @call "{name}"')
        if "args" in value and value.get("args") is not None:
            _walk_card_value(value.get("args"), f"{path}.args", errors)
        for key, nested in value.items():
            if key in ("@call", "args"):
                continue
            _walk_card_value(nested, f"{path}.{key}", errors)
        return
    if isinstance(value, list):
        for index, entry in enumerate(value):
            _walk_card_value(entry, f"{path}[{index}]", errors)
        return
    if not _is_dict(value):
        return
    for key, nested in value.items():
        if isinstance(value.get("@path"), str) and key == "@path":
            continue
        _walk_card_value(nested, f"{path}.{key}", errors)


def _check_data_roots(data: Any, item_path: str, errors: list[str]) -> None:
    if not _is_dict(data):
        return
    for key in data:
        name = str(key)
        if name not in _BLIND_DATA_ROOTS:
            errors.append(f'blind_leak: {item_path}.data.{name} refuses data key "{name}"')


def _check_agent(data: Any, item_path: str, errors: list[str]) -> None:
    if not _is_dict(data) or "agent" not in data:
        return
    agent = data.get("agent")
    if agent is None:
        return
    if _is_dict(agent) and len(agent) == 0:
        return
    errors.append(f"blind_leak: {item_path}.data.agent refuses non-empty /agent")


def _check_facets(facets: Any, item_path: str, data: set[int], errors: list[str]) -> None:
    if not _is_dict(facets):
        return
    for key in facets:
        name = str(key)
        if name not in _BLIND_FACET_KEYS:
            errors.append(f'blind_leak: {item_path}.facets.{name} refuses facet key "{name}"')
    _scan_keys(facets, f"{item_path}.facets", _FORBIDDEN, "forbidden", data, errors)


def _check_card(card: Any, item_path: str, errors: list[str]) -> None:
    if not isinstance(card, list):
        return
    for index, entry in enumerate(card):
        if not _is_dict(entry):
            continue
        path = f"{item_path}.card[{index}]"
        if entry.get("component") == "Suggestion":
            errors.append(f"blind_leak: {path} refuses Suggestion component")
        for key, value in entry.items():
            if key in ("id", "component"):
                continue
            _walk_card_value(value, f"{path}.{key}", errors)


def _check_item_forbidden_except_card(
    item: dict[str, Any],
    item_path: str,
    data: set[int],
    errors: list[str],
) -> None:
    for key, nested in item.items():
        name = str(key)
        if name == "card":
            continue
        child_path = f"{item_path}.{name}"
        if name_hit(_FORBIDDEN, item, name, data):
            errors.append(f'blind_leak: {child_path} refuses forbidden key "{name}"')
        _scan_keys(nested, child_path, _FORBIDDEN, "forbidden", data, errors)


def _check_item(item: Any, index: int, data: set[int], errors: list[str]) -> None:
    if not _is_dict(item):
        return
    item_path = f"$.items[{index}]"
    item_data = item.get("data")
    _check_data_roots(item_data, item_path, errors)
    _check_agent(item_data, item_path, errors)
    if _is_dict(item_data):
        _scan_keys(item_data.get("item"), f"{item_path}.data.item", _FORBIDDEN, "forbidden", data, errors)
    _check_facets(item.get("facets"), item_path, data, errors)
    _check_item_forbidden_except_card(item, item_path, data, errors)
    ruling = item.get("ruling")
    if _is_dict(ruling):
        for key in prefilled_answer_keys(ruling):
            errors.append(f'blind_leak: {item_path}.ruling.{key} refuses prefilled answer key "{key}"')
    _scan_keys(item, item_path, _BLIND_IDENTITY_NAMES, "identity", data, errors)
    _check_card(item.get("card"), item_path, errors)


def _check_entry_mode(entry: dict[str, Any], entry_path: str, errors: list[str]) -> None:
    """A saved answer's epistemic_mode, when present and not null, must be exactly "blind"."""
    mode = entry.get("epistemic_mode")
    if mode is None or mode == "blind":
        return
    path = f"{entry_path}.epistemic_mode"
    errors.append(f'blind_leak: {path} refuses epistemic_mode "{mode}" in a saved answer')


def _check_answer_entries(
    answers: Any,
    path: str,
    allowed: frozenset[str],
    data: set[int],
    errors: list[str],
) -> None:
    if answers is None:
        return
    _scan_keys(answers, path, _BLIND_IDENTITY_NAMES, "identity", data, errors)
    if _is_dict(answers):
        for cid, entry in answers.items():
            name = str(cid)
            entry_path = f"{path}.{name}"
            if _is_dict(entry):
                _check_entry_mode(entry, entry_path, errors)
                for key in entry:
                    key_name = str(key)
                    if key_name not in allowed:
                        errors.append(f'blind_leak: {entry_path}.{key_name} refuses answer key "{key_name}"')
            _scan_saved_answer_forbidden(entry, entry_path, data, errors)
        return
    if isinstance(answers, list):
        for index, entry in enumerate(answers):
            entry_path = f"{path}[{index}]"
            if _is_dict(entry):
                _check_entry_mode(entry, entry_path, errors)
                for key in entry:
                    name = str(key)
                    if name not in allowed:
                        errors.append(f'blind_leak: {entry_path}.{name} refuses answer key "{name}"')
            _scan_saved_answer_forbidden(entry, entry_path, data, errors)


def _scan_saved_answer_forbidden(
    entry: Any,
    path: str,
    data: set[int],
    errors: list[str],
) -> None:
    """Scan a saved-answer entry; ``quote`` and ``note`` are allowed inside ``answer``."""
    if not _is_dict(entry):
        _scan_keys(entry, path, _FORBIDDEN, "forbidden", data, errors)
        return
    for key, nested in entry.items():
        name = str(key)
        child_path = f"{path}.{name}"
        if name == "answer" and _is_dict(nested):
            for answer_key, answer_val in nested.items():
                answer_name = str(answer_key)
                answer_path = f"{child_path}.{answer_name}"
                # The exception keeps the exact fold: `quo-te` is not `quote` and gets no exception.
                folded = fold_blind_key(answer_name)
                if folded in _REVIEWER_ANSWER_KEYS:
                    if answer_val is None or isinstance(answer_val, str):
                        continue
                    errors.append(f'blind_leak: {answer_path} refuses non-text reviewer key "{answer_name}"')
                    _scan_keys(answer_val, answer_path, _FORBIDDEN, "forbidden", data, errors)
                    continue
                if name_hit(_FORBIDDEN, nested, answer_name, data):
                    errors.append(f'blind_leak: {answer_path} refuses forbidden key "{answer_name}"')
                _scan_keys(answer_val, answer_path, _FORBIDDEN, "forbidden", data, errors)
            continue
        if name_hit(_FORBIDDEN, entry, name, data):
            errors.append(f'blind_leak: {child_path} refuses forbidden key "{name}"')
        _scan_keys(nested, child_path, _FORBIDDEN, "forbidden", data, errors)


def _check_waivers(packet: dict[str, Any], data: set[int], errors: list[str]) -> None:
    for key, waivers in packet.items():
        if not name_hit(_WAIVERS_NAME, packet, str(key), data):
            continue
        if waivers is not None and not (isinstance(waivers, list) and not waivers):
            errors.append(f'blind_leak: $.{key} refuses non-empty waivers key "{key}"')


def _check_top_level(packet: dict[str, Any], data: set[int], errors: list[str]) -> None:
    for key in packet:
        name = str(key)
        if name_hit(_BLIND_TOP_LEVEL_NAMES, packet, name, data):
            errors.append(f'blind_leak: $.{name} refuses top-level key "{name}"')
    _check_waivers(packet, data, errors)
    _check_answer_entries(
        packet.get("answers"),
        "answers",
        _BLIND_ANSWER_ENTRY_KEYS,
        data,
        errors,
    )
    _check_answer_entries(
        packet.get("saved_answers"),
        "saved_answers",
        _BLIND_SAVED_ANSWER_ENTRY_KEYS,
        data,
        errors,
    )
    _check_sheet_items(packet.get("sheet_items"), data, errors)
    for key, value in packet.items():
        name = str(key)
        if name == "items":
            continue
        if name_hit(_BLIND_IDENTITY_NAMES, packet, name, data):
            errors.append(f'blind_leak: $.{name} refuses identity key "{name}"')
        _scan_keys(value, f"$.{name}", _BLIND_IDENTITY_NAMES, "identity", data, errors)
    for key, value in packet.items():
        name = str(key)
        if name in ("items", "answers", "saved_answers", "sheet_items"):
            continue
        if name_hit(_FORBIDDEN, packet, name, data):
            errors.append(f'blind_leak: $.{name} refuses forbidden key "{name}"')
        _scan_keys(value, f"$.{name}", _FORBIDDEN, "forbidden", data, errors)


def _check_sheet_items(sheet_items: Any, data: set[int], errors: list[str]) -> None:
    if sheet_items is None:
        return
    _scan_keys(sheet_items, "$.sheet_items", _BLIND_IDENTITY_NAMES, "identity", data, errors)
    _scan_keys(sheet_items, "$.sheet_items", _FORBIDDEN, "forbidden", data, errors)
    if not isinstance(sheet_items, list):
        errors.append("blind_leak: $.sheet_items refuses a non-array sheet_items value")
        return
    for index, entry in enumerate(sheet_items):
        path = f"$.sheet_items[{index}]"
        if not _is_dict(entry):
            errors.append(f"blind_leak: {path} refuses a sheet item that is not an object")
            continue
        item_id = entry.get("item_id")
        text = entry.get("text")
        if not isinstance(item_id, str) or not isinstance(text, str):
            errors.append(f"blind_leak: {path} refuses a sheet item without string item_id and text")
        for key in entry:
            name = str(key)
            if name not in _SHEET_ITEM_KEYS:
                errors.append(f'blind_leak: {path}.{name} refuses sheet item key "{name}"')


def _find_blind_leaks(packet: Any) -> list[str]:
    from doquet.shell import exact_key_objects

    errors: list[str] = []
    if not _is_dict(packet):
        return errors
    data = exact_key_objects(packet)
    _check_top_level(packet, data, errors)
    items = packet.get("items")
    if not isinstance(items, list):
        return errors
    for index, item in enumerate(items):
        _check_item(item, index, data, errors)
    return errors


def find_blind_leaks(packet: Any) -> list[str]:
    """Return blind-isolation leaks in a v2 packet. Never raises on JSON-shaped input."""
    try:
        return _find_blind_leaks(packet)
    except RecursionError:
        return [f"blind_leak: {_NESTING_TOO_DEEP}"]

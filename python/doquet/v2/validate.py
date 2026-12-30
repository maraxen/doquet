"""Envelope, tree, limits, props, functions, actions, choices, URL and blind checks for doquet/2 packets."""

from __future__ import annotations

import json
import math
from typing import Any

from doquet.catalog import CATALOG_PATH
from doquet.packet_v2 import check_tree, find_blind_leaks
from doquet.shell import MAX_CARD_NODES_PER_ITEM, MAX_PACKET_ITEMS
from doquet.v2.catalog import component_names, function_args, function_names, validate_props
from doquet.v2.problems import Problem
from doquet.v2.urls import is_safe_url

_CATALOG_ID: str = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["id"]
_VIEW_TYPES = frozenset({"stack", "list", "board"})
_EPISTEMIC_MODES = frozenset({"blind", "triage"})
_NESTING_PREFIX = "nesting too deep"
_ALLOWED_ACTIONS = frozenset({"rule", "open", "copy"})
_RESERVED_NODE_PROPS = ("surface", "ancestors", "actionsLocked")
_RULING_KINDS = frozenset({"choice", "tags", "conflict", "ack", "approve", "preview"})
_NOTE_VALUES = frozenset({"none", "optional", "required"})
_FEEDBACK_KINDS = frozenset({"general", "algedonic"})
_BATCH_KINDS = frozenset({"promote_relayed", "ack", "classify"})
_REQUIRED_FIELDS = frozenset({"quote", "reviewed", "candidate"})
_COMPONENT_NAMES = component_names()
_FUNCTION_NAMES = function_names()


def validate(packet: object) -> list[Problem]:
    """Return refuse problems for a v2 packet. An empty list means accept.

    Never raises on bad input: ``RecursionError`` becomes ``nesting_too_deep``,
    and non-dict input becomes ``unsupported_schema``.
    """
    try:
        return _validate(packet)
    except RecursionError:
        return [Problem("nesting_too_deep", "$", "nesting too deep")]


def _validate(packet: object) -> list[Problem]:
    _walk(packet)
    if not _is_record(packet) or packet.get("schema") != "doquet/2":
        return [
            Problem(
                "unsupported_schema",
                "$.schema",
                f'Unsupported schema "{_schema_label(packet)}"; expected "doquet/2"',
            )
        ]
    return _validate_v2(packet)


def _validate_v2(raw: dict[str, Any]) -> list[Problem]:
    errors: list[Problem] = []

    if not isinstance(raw.get("a2ui_version"), str) or raw.get("a2ui_version") != "1.0":
        errors.append(
            Problem(
                "unsupported_a2ui_version",
                "$.a2ui_version",
                f'Unsupported a2ui_version "{raw.get("a2ui_version")}"; expected "1.0"',
            )
        )

    if not isinstance(raw.get("catalog"), str) or raw.get("catalog") != _CATALOG_ID:
        errors.append(
            Problem(
                "unknown_catalog",
                "$.catalog",
                f'Unknown catalog "{raw.get("catalog")}"; expected "{_CATALOG_ID}"',
            )
        )

    mode = raw.get("epistemic_mode")
    if not isinstance(mode, str) or mode not in _EPISTEMIC_MODES:
        errors.append(
            Problem(
                "unsupported_schema",
                "$.epistemic_mode",
                f'epistemic_mode "{mode}" must be "blind" or "triage"',
            )
        )

    packet_id = raw.get("packet_id")
    if not isinstance(packet_id, str) or packet_id == "":
        errors.append(Problem("missing_packet_id", "$.packet_id", "Packet is missing packet_id"))

    _check_views(raw, errors)

    items = raw.get("items")
    if not isinstance(items, list):
        errors.append(Problem("unsupported_schema", "$.items", "Packet items must be an array"))
    else:
        if len(items) > MAX_PACKET_ITEMS:
            errors.append(
                Problem(
                    "too_many_items",
                    "$.items",
                    f"Packet has {len(items)} items; at most {MAX_PACKET_ITEMS} are allowed",
                )
            )
            # Already refused; do not walk the items.
            return errors
        seen_items: dict[str, int] = {}
        for index, item in enumerate(items):
            _check_item(item, index, errors)
            if not _is_record(item) or not isinstance(item.get("item_id"), str) or item.get("item_id") == "":
                continue
            item_id = item["item_id"]
            previous = seen_items.get(item_id)
            if previous is not None:
                errors.append(
                    Problem(
                        "duplicate_item",
                        f"$.items[{index}].item_id",
                        f'Duplicate item_id "{item_id}" at items[{index}] (also at items[{previous}])',
                    )
                )
            else:
                seen_items[item_id] = index

    _check_nonfinite(raw, "$", errors)
    if raw.get("epistemic_mode") == "blind":
        errors.extend(_blind_problems(raw))
    return errors


def _blind_problems(packet: dict[str, Any]) -> list[Problem]:
    problems: list[Problem] = []
    for raw in find_blind_leaks(packet):
        body = raw[len("blind_leak: ") :] if raw.startswith("blind_leak: ") else raw
        path = body.split(" refuses", 1)[0] if " refuses" in body else "$"
        problems.append(Problem("blind_leak", path, body))
    return problems


def _check_views(raw: dict[str, Any], errors: list[Problem]) -> None:
    default_view = raw.get("default_view")
    if "views" in raw:
        views = raw["views"]
        if not isinstance(views, list):
            errors.append(Problem("unsupported_schema", "$.views", "views must be an array"))
        else:
            seen_views: dict[str, int] = {}
            for index, view in enumerate(views):
                if (
                    not _is_record(view)
                    or not isinstance(view.get("id"), str)
                    or not isinstance(view.get("type"), str)
                    or view.get("type") not in _VIEW_TYPES
                ):
                    errors.append(
                        Problem(
                            "unsupported_schema",
                            f"$.views[{index}]",
                            f"View at $.views[{index}] must have id and type stack, list or board",
                        )
                    )
                    continue
                view_id = view["id"]
                previous = seen_views.get(view_id)
                if previous is not None:
                    errors.append(
                        Problem(
                            "duplicate_view",
                            f"$.views[{index}].id",
                            f'Duplicate view id "{view_id}" at $.views[{index}] (also at $.views[{previous}])',
                        )
                    )
                else:
                    seen_views[view_id] = index
            if isinstance(default_view, str) and default_view != "":
                declared = [
                    view["id"]
                    for view in views
                    if _is_record(view) and isinstance(view.get("id"), str)
                ]
                pool = declared if declared else ["stack", "list", "board"]
                if default_view not in pool:
                    errors.append(
                        Problem(
                            "bad_default_view",
                            "$.default_view",
                            f'default_view "{default_view}" names no view',
                        )
                    )
    elif isinstance(default_view, str) and default_view != "":
        if default_view not in _VIEW_TYPES:
            errors.append(
                Problem(
                    "bad_default_view",
                    "$.default_view",
                    f'default_view "{default_view}" names no view',
                )
            )


def _check_item(item: object, index: int, errors: list[Problem]) -> None:
    path = f"$.items[{index}]"
    if not _is_record(item):
        errors.append(Problem("unsupported_schema", path, f"Item at {path} must be an object"))
        return
    item_id = item["item_id"] if isinstance(item.get("item_id"), str) and item.get("item_id") != "" else str(item.get("item_id"))
    if not isinstance(item.get("item_id"), str) or item.get("item_id") == "":
        errors.append(Problem("unsupported_schema", f"{path}.item_id", f"Item at {path} is missing item_id"))
    if not isinstance(item.get("inputs_sha256"), str):
        errors.append(
            Problem("unsupported_schema", f"{path}.inputs_sha256", f'Item "{item_id}" is missing inputs_sha256')
        )
    if "facets" in item:
        facets = item["facets"]
        if not _is_record(facets):
            errors.append(
                Problem("unsupported_schema", f"{path}.facets", f'Item "{item_id}" facets must be an object')
            )
        else:
            for key, value in facets.items():
                if _is_nonfinite_number(value):
                    errors.append(
                        Problem(
                            "bad_props",
                            f"{path}.facets.{key}",
                            f'Facet "{key}" value must be a finite number',
                        )
                    )
                elif not _is_facet_value(value):
                    errors.append(
                        Problem(
                            "unsupported_schema",
                            f"{path}.facets.{key}",
                            f'Facet "{key}" value must be string, number or boolean',
                        )
                    )

    item_id_for_ruling = item["item_id"] if isinstance(item.get("item_id"), str) and item.get("item_id") != "" else str(item.get("item_id"))
    _check_ruling_shape(item.get("ruling"), f"{path}.ruling", item_id_for_ruling, errors)
    _check_choice_collisions(item.get("ruling"), path, item_id_for_ruling, errors)

    data = item.get("data")
    if not _is_record(data):
        errors.append(Problem("unsupported_schema", f"{path}.data", f'Item "{item_id}" data must be an object'))
    elif "ruling" in data:
        errors.append(
            Problem(
                "ruling_in_data",
                f"{path}.data.ruling",
                f'Item "{item_id}" data sets reserved key "ruling"',
            )
        )

    card = item.get("card")
    if not isinstance(card, list):
        errors.append(
            Problem(
                "missing_root",
                f"{path}.card",
                f'Item "{item_id}" card must be an array with root id "root"',
            )
        )
        return
    errors.extend(_tree_problems(item, path))
    if len(card) > MAX_CARD_NODES_PER_ITEM:
        return
    _check_reserved_props(card, path, errors)
    _check_actions_and_urls(card, path, errors)
    _check_catalog(card, path, errors)


def _tree_problems(item: dict[str, Any], item_path: str) -> list[Problem]:
    problems: list[Problem] = []
    for raw in check_tree(item):
        if raw.startswith(_NESTING_PREFIX):
            problems.append(Problem("nesting_too_deep", f"{item_path}.card", raw))
            continue
        code, sep, message = raw.partition(": ")
        if not sep:
            code, message = raw, raw
        problems.append(Problem(code, _tree_path(item_path, raw), message if sep else raw))
    return problems


def _tree_path(item_path: str, raw: str) -> str:
    marker = "card["
    start = raw.find(marker)
    if start < 0:
        return f"{item_path}.card"
    rest = raw[start:]
    end = rest.find("]")
    if end < 0:
        return f"{item_path}.card"
    return f"{item_path}.{rest[: end + 1]}"


def _check_reserved_props(card: list[Any], item_path: str, errors: list[Problem]) -> None:
    for index, entry in enumerate(card):
        if not _is_record(entry):
            continue
        for name in _RESERVED_NODE_PROPS:
            if name not in entry:
                continue
            errors.append(
                Problem(
                    "reserved_prop",
                    f"{item_path}.card[{index}].{name}",
                    f'Card node "{entry.get("id", index)}" carries reserved prop "{name}"',
                )
            )


def _action_event_name(action: object) -> str | None:
    if isinstance(action, str):
        return action
    if not _is_record(action):
        return None
    event = action.get("event")
    if _is_record(event) and isinstance(event.get("name"), str):
        return event["name"]
    if isinstance(action.get("name"), str):
        return action["name"]
    return None


def _check_actions_and_urls(card: list[Any], item_path: str, errors: list[Problem]) -> None:
    for index, entry in enumerate(card):
        if not _is_record(entry):
            continue
        path = f"{item_path}.card[{index}]"
        if "action" in entry:
            name = _action_event_name(entry.get("action"))
            if name is None or name not in _ALLOWED_ACTIONS:
                shown = name if name is not None else str(entry.get("action"))
                errors.append(
                    Problem(
                        "unknown_action",
                        f"{path}.action",
                        f'Unknown action "{shown}" on component "{entry.get("id", index)}"',
                    )
                )
        if entry.get("component") != "OpenLink":
            continue
        node_id = str(entry.get("id", index))
        if "url" not in entry:
            errors.append(Problem("bad_url", f"{path}.url", f"OpenLink {node_id} has no url"))
        elif isinstance(entry.get("url"), str):
            url = entry["url"]
            if not is_safe_url(url):
                errors.append(
                    Problem(
                        "bad_url",
                        f"{path}.url",
                        f'OpenLink url "{url}" is not a safe http(s) or relative URL',
                    )
                )
        elif not _is_binding_or_call(entry.get("url")):
            errors.append(
                Problem(
                    "bad_url",
                    f"{path}.url",
                    f"OpenLink {node_id} url is not a string or a binding",
                )
            )


def _check_choice_collisions(
    ruling: object, item_path: str, item_id: str, errors: list[Problem]
) -> None:
    if not _is_record(ruling) or ruling.get("kind") != "choice" or not isinstance(ruling.get("choices"), list):
        return
    keys: dict[str, int] = {}
    swipes: dict[str, int] = {}
    for index, choice in enumerate(ruling["choices"]):
        if not _is_record(choice):
            continue
        key = choice.get("key")
        if isinstance(key, str) and key != "":
            if key in keys:
                errors.append(
                    Problem(
                        "key_collision",
                        f"{item_path}.ruling.choices[{index}].key",
                        f'Item "{item_id}" choice key "{key}" is used more than once',
                    )
                )
            else:
                keys[key] = index
        swipe = choice.get("swipe")
        if swipe == "left" or swipe == "right":
            if swipe in swipes:
                errors.append(
                    Problem(
                        "swipe_collision",
                        f"{item_path}.ruling.choices[{index}].swipe",
                        f'Item "{item_id}" swipe direction "{swipe}" is used more than once',
                    )
                )
            else:
                swipes[swipe] = index


def _ruling_error(path: str, item_id: str, field: str, detail: str) -> Problem:
    return Problem("bad_ruling", path, f'Item "{item_id}" ruling {field} {detail}')


# The characters JavaScript's String.prototype.trim() removes. A detail is blank
# under the same rule in TypeScript (load.ts) and here, so both refuse the same values.
_JS_TRIM_CODES = (
    *range(0x09, 0x0E),
    0x20,
    0xA0,
    0x1680,
    *range(0x2000, 0x200B),
    0x2028,
    0x2029,
    0x202F,
    0x205F,
    0x3000,
    0xFEFF,
)
_JS_TRIM_CHARS = "".join(chr(code) for code in _JS_TRIM_CODES)


def _is_blank_detail(value: object) -> bool:
    return not isinstance(value, str) or value.strip(_JS_TRIM_CHARS) == ""


def _is_string_array(value: object) -> bool:
    return isinstance(value, list) and all(isinstance(entry, str) for entry in value)


def _check_optional_string_array(
    ruling: dict[str, Any], field: str, path: str, item_id: str, errors: list[Problem]
) -> None:
    if ruling.get(field) is None and field not in ruling:
        return
    if field not in ruling:
        return
    if ruling[field] is None:
        # TypeScript treats undefined as absent; JSON null is present and refused.
        errors.append(_ruling_error(f"{path}.{field}", item_id, field, "must be a string array"))
        return
    if not _is_string_array(ruling[field]):
        errors.append(_ruling_error(f"{path}.{field}", item_id, field, "must be a string array"))


def _check_optional_boolean(
    ruling: dict[str, Any], field: str, path: str, item_id: str, errors: list[Problem]
) -> None:
    if field not in ruling:
        return
    if ruling[field] is None:
        errors.append(_ruling_error(f"{path}.{field}", item_id, field, "must be a boolean"))
        return
    if not isinstance(ruling[field], bool):
        errors.append(_ruling_error(f"{path}.{field}", item_id, field, "must be a boolean"))


def _own_action_values(ruling: dict[str, Any]) -> list[str]:
    kind = ruling.get("kind")
    if kind == "choice" and isinstance(ruling.get("choices"), list):
        values: list[str] = []
        for choice in ruling["choices"]:
            if _is_record(choice) and isinstance(choice.get("value"), str):
                values.append(choice["value"])
        return values
    if kind == "ack":
        actions = ruling.get("actions")
        return list(actions) if _is_string_array(actions) and len(actions) > 0 else ["ack"]
    if kind == "approve":
        actions = ruling.get("actions")
        return (
            list(actions)
            if _is_string_array(actions) and len(actions) > 0
            else ["approve", "dismiss"]
        )
    return []


def _check_note_required_for(
    ruling: dict[str, Any], path: str, item_id: str, errors: list[Problem]
) -> None:
    if "note_required_for" not in ruling:
        return
    kind = ruling.get("kind")
    if kind in {"tags", "conflict", "preview"}:
        errors.append(
            _ruling_error(
                f"{path}.note_required_for",
                item_id,
                "note_required_for",
                "note_required_for is only allowed on ack, approve and choice",
            )
        )
        return
    listed = ruling["note_required_for"]
    if not _is_string_array(listed):
        errors.append(
            _ruling_error(
                f"{path}.note_required_for",
                item_id,
                "note_required_for",
                "must be an array of strings",
            )
        )
        return
    if ruling.get("note") == "none" and len(listed) > 0:
        errors.append(
            _ruling_error(
                f"{path}.note_required_for",
                item_id,
                "note_required_for",
                'note "none" cannot be combined with a non-empty note_required_for',
            )
        )
    allowed = set(_own_action_values(ruling))
    for value in listed:
        if value not in allowed:
            errors.append(
                _ruling_error(
                    f"{path}.note_required_for",
                    item_id,
                    "note_required_for",
                    f'"{value}" is not one of this ruling\'s actions',
                )
            )


def _check_fields_required_for(
    ruling: dict[str, Any], path: str, item_id: str, errors: list[Problem]
) -> None:
    if "fields_required_for" not in ruling:
        return

    def refuse(detail: str) -> None:
        errors.append(_ruling_error(f"{path}.fields_required_for", item_id, "fields_required_for", detail))

    kind = ruling.get("kind")
    if kind not in {"ack", "approve"}:
        refuse("fields_required_for is only allowed on ack and approve")
        return
    listed = ruling["fields_required_for"]
    if not _is_record(listed) or not all(_is_string_array(fields) for fields in listed.values()):
        refuse("must be an object of string arrays")
        return
    allowed = set(_own_action_values(ruling))
    for action in sorted(listed, key=str):
        fields = listed[action]
        if action not in allowed:
            refuse(f'"{action}" is not one of this ruling\'s actions')
        for field in fields:
            if field not in _REQUIRED_FIELDS:
                refuse(f'"{field}" is not quote, reviewed or candidate')
            elif kind == "ack" and field != "quote":
                refuse(f'"{field}" is not allowed on ack, which may list only quote')


def _check_conflict_candidates(
    ruling: dict[str, Any], path: str, item_id: str, errors: list[Problem]
) -> None:
    if "candidates" not in ruling:
        return
    candidates = ruling["candidates"]
    if not isinstance(candidates, list):
        errors.append(
            _ruling_error(
                f"{path}.candidates",
                item_id,
                "candidates",
                "must be an array of candidate objects",
            )
        )
        return
    seen_ids: set[str] = set()
    for index, candidate in enumerate(candidates):
        candidate_path = f"{path}.candidates[{index}]"
        ruling_id = candidate.get("ruling_id") if _is_record(candidate) else None
        if (
            not _is_record(candidate)
            or not isinstance(ruling_id, str)
            or ruling_id == ""
        ):
            errors.append(
                _ruling_error(
                    candidate_path,
                    item_id,
                    "ruling_id",
                    f"candidate at {candidate_path} must have a non-empty string ruling_id",
                )
            )
        elif ruling_id in seen_ids:
            errors.append(
                _ruling_error(
                    candidate_path,
                    item_id,
                    "ruling_id",
                    f'candidate at {candidate_path} repeats ruling_id "{ruling_id}"',
                )
            )
        else:
            seen_ids.add(ruling_id)
        if not _is_record(candidate) or not _is_record(candidate.get("verdicts")):
            errors.append(
                _ruling_error(
                    candidate_path,
                    item_id,
                    "verdicts",
                    f"candidate at {candidate_path} must have object verdicts",
                )
            )
            continue
        verdicts = candidate["verdicts"]
        if any(not isinstance(severity, str) for severity in verdicts.values()):
            errors.append(
                _ruling_error(
                    f"{candidate_path}.verdicts",
                    item_id,
                    "verdicts",
                    f"candidate verdicts at {candidate_path} must map strings to strings",
                )
            )
        if "rewrite" in candidate and candidate["rewrite"] is not None and not isinstance(candidate["rewrite"], str):
            errors.append(
                _ruling_error(
                    f"{candidate_path}.rewrite",
                    item_id,
                    "rewrite",
                    f"candidate rewrite at {candidate_path} must be a string or null",
                )
            )
        if (
            "owner_rewrite" in candidate
            and candidate["owner_rewrite"] is not None
            and not isinstance(candidate["owner_rewrite"], str)
        ):
            errors.append(
                _ruling_error(
                    f"{candidate_path}.owner_rewrite",
                    item_id,
                    "owner_rewrite",
                    f"candidate owner_rewrite at {candidate_path} must be a string or null",
                )
            )
        if "made_at" in candidate and not isinstance(candidate["made_at"], str):
            errors.append(
                _ruling_error(
                    f"{candidate_path}.made_at",
                    item_id,
                    "made_at",
                    f"candidate made_at at {candidate_path} must be a string",
                )
            )


def _check_ruling_shape(ruling: object, path: str, item_id: str, errors: list[Problem]) -> None:
    if not _is_record(ruling) or not isinstance(ruling.get("kind"), str) or ruling.get("kind") not in _RULING_KINDS:
        kind = str(ruling.get("kind")) if _is_record(ruling) else type(ruling).__name__
        errors.append(_ruling_error(path, item_id, "kind", f'"{kind}" is not a v2 ruling kind'))
        return
    if "note" in ruling and ruling["note"] is not None:
        note = ruling["note"]
        if not isinstance(note, str) or note not in _NOTE_VALUES:
            errors.append(
                _ruling_error(f"{path}.note", item_id, "note", f'"{note}" is not none, optional or required')
            )
    elif "note" in ruling and ruling["note"] is None:
        errors.append(
            _ruling_error(f"{path}.note", item_id, "note", '"None" is not none, optional or required')
        )

    _check_note_required_for(ruling, path, item_id, errors)
    _check_fields_required_for(ruling, path, item_id, errors)

    kind = ruling["kind"]
    if kind == "choice":
        choices = ruling.get("choices")
        if not isinstance(choices, list) or len(choices) == 0:
            errors.append(_ruling_error(f"{path}.choices", item_id, "choices", "must be a non-empty array"))
            return
        values: dict[str, int] = {}
        for index, choice in enumerate(choices):
            choice_path = f"{path}.choices[{index}]"
            if (
                not _is_record(choice)
                or not isinstance(choice.get("value"), str)
                or not isinstance(choice.get("label"), str)
            ):
                errors.append(
                    _ruling_error(
                        choice_path,
                        item_id,
                        "choices",
                        f"choice at {choice_path} must have string value and label",
                    )
                )
                continue
            if "key" in choice:
                if not isinstance(choice["key"], str) or choice["key"] == "":
                    errors.append(_ruling_error(f"{choice_path}.key", item_id, "key", "must be a non-empty string"))
            if "swipe" in choice:
                if choice["swipe"] != "left" and choice["swipe"] != "right":
                    errors.append(
                        _ruling_error(f"{choice_path}.swipe", item_id, "swipe", 'must be "left" or "right"')
                    )
            if "detail" in choice:
                if _is_blank_detail(choice["detail"]):
                    errors.append(
                        _ruling_error(f"{choice_path}.detail", item_id, "detail", "must be a non-blank string")
                    )
            previous = values.get(choice["value"])
            if previous is not None:
                errors.append(
                    _ruling_error(
                        f"{choice_path}.value",
                        item_id,
                        "value",
                        f'"{choice["value"]}" is used more than once',
                    )
                )
            else:
                values[choice["value"]] = index
        return
    if kind == "tags":
        if not _is_string_array(ruling.get("tags")) or len(ruling.get("tags") or []) == 0:
            errors.append(_ruling_error(f"{path}.tags", item_id, "tags", "must be a non-empty string array"))
        if not _is_string_array(ruling.get("severities")) or len(ruling.get("severities") or []) == 0:
            errors.append(
                _ruling_error(f"{path}.severities", item_id, "severities", "must be a non-empty string array")
            )
        return
    if kind == "conflict":
        _check_optional_string_array(ruling, "tags", path, item_id, errors)
        _check_optional_string_array(ruling, "severities", path, item_id, errors)
        _check_conflict_candidates(ruling, path, item_id, errors)
        return
    if kind == "ack":
        _check_optional_string_array(ruling, "actions", path, item_id, errors)
        if "feedback_kind" in ruling and ruling["feedback_kind"] is not None:
            feedback = ruling["feedback_kind"]
            if not isinstance(feedback, str) or feedback not in _FEEDBACK_KINDS:
                errors.append(
                    _ruling_error(
                        f"{path}.feedback_kind",
                        item_id,
                        "feedback_kind",
                        f'"{feedback}" is not general or algedonic',
                    )
                )
        elif "feedback_kind" in ruling:
            errors.append(
                _ruling_error(
                    f"{path}.feedback_kind",
                    item_id,
                    "feedback_kind",
                    f'"{ruling["feedback_kind"]}" is not general or algedonic',
                )
            )
        if "batch_kind" in ruling and ruling["batch_kind"] is not None:
            batch = ruling["batch_kind"]
            if not isinstance(batch, str) or batch not in _BATCH_KINDS:
                errors.append(
                    _ruling_error(
                        f"{path}.batch_kind",
                        item_id,
                        "batch_kind",
                        f'"{batch}" is not promote_relayed, ack or classify',
                    )
                )
        elif "batch_kind" in ruling:
            errors.append(
                _ruling_error(
                    f"{path}.batch_kind",
                    item_id,
                    "batch_kind",
                    f'"{ruling["batch_kind"]}" is not promote_relayed, ack or classify',
                )
            )
        _check_optional_boolean(ruling, "needs_quote", path, item_id, errors)
        _check_optional_boolean(ruling, "flow_lock", path, item_id, errors)
        _check_optional_boolean(ruling, "require_note", path, item_id, errors)
        return
    if kind == "approve":
        _check_optional_string_array(ruling, "actions", path, item_id, errors)
        if "candidates" in ruling and ruling["candidates"] is not None:
            candidates = ruling["candidates"]
            if not isinstance(candidates, list):
                errors.append(
                    _ruling_error(
                        f"{path}.candidates",
                        item_id,
                        "candidates",
                        "must be an array of objects with string figure_id",
                    )
                )
            else:
                for index, candidate in enumerate(candidates):
                    if not _is_record(candidate) or not isinstance(candidate.get("figure_id"), str):
                        errors.append(
                            _ruling_error(
                                f"{path}.candidates[{index}]",
                                item_id,
                                "figure_id",
                                f"candidate at {path}.candidates[{index}] must have string figure_id",
                            )
                        )
        elif "candidates" in ruling:
            errors.append(
                _ruling_error(
                    f"{path}.candidates",
                    item_id,
                    "candidates",
                    "must be an array of objects with string figure_id",
                )
            )
        _check_optional_boolean(ruling, "allow_dismiss", path, item_id, errors)
        return
    if kind == "preview":
        if "command" in ruling and ruling["command"] is not None and not isinstance(ruling["command"], str):
            errors.append(_ruling_error(f"{path}.command", item_id, "command", "must be a string"))
        elif "command" in ruling and ruling["command"] is None:
            errors.append(_ruling_error(f"{path}.command", item_id, "command", "must be a string"))
        _check_optional_boolean(ruling, "read_only", path, item_id, errors)


def _is_call(value: object) -> bool:
    return _is_record(value) and isinstance(value.get("@call"), str)


def _is_binding_or_call_value(value: object) -> bool:
    return _is_record(value) and ("@path" in value or "@call" in value)


def _check_call_shape(name: str, args: object, path: str, errors: list[Problem]) -> None:
    raw_args = args if _is_record(args) else {}
    if name == "and" or name == "or":
        values = raw_args.get("values")
        if not _is_binding_or_call_value(values) and (not isinstance(values, list) or len(values) < 2):
            errors.append(Problem("bad_props", path, f"{name} requires values: array of at least 2"))
        return
    if name == "not":
        if "value" not in raw_args:
            errors.append(Problem("bad_props", path, "not requires value"))
        return
    specs = function_args(name)
    for arg, spec in specs.items():
        if spec.get("required") is True and arg not in raw_args:
            errors.append(Problem("bad_props", path, f'{name} requires arg "{arg}"'))


def _walk_unknown_functions(value: object, path: str, errors: list[Problem]) -> None:
    if _is_call(value):
        name = value["@call"]
        if name not in _FUNCTION_NAMES:
            errors.append(Problem("unknown_function", path, f'Unknown function "{name}"'))
        else:
            _check_call_shape(name, value.get("args"), path, errors)
        if "args" in value:
            _walk_unknown_functions(value.get("args"), f"{path}.args", errors)
        return
    if isinstance(value, list):
        for index, nested in enumerate(value):
            _walk_unknown_functions(nested, f"{path}[{index}]", errors)
        return
    if _is_record(value):
        for key, nested in value.items():
            _walk_unknown_functions(nested, f"{path}.{key}", errors)


def _check_catalog(card: list[Any], item_path: str, errors: list[Problem]) -> None:
    for index, entry in enumerate(card):
        if not _is_record(entry) or not isinstance(entry.get("id"), str) or not isinstance(entry.get("component"), str):
            continue
        path = f"{item_path}.card[{index}]"
        if entry["component"] not in _COMPONENT_NAMES:
            errors.append(
                Problem(
                    "unknown_component",
                    f"{path}.component",
                    f'Unknown component "{entry["component"]}"',
                )
            )
        else:
            for prop_error in validate_props(entry):
                suffix = prop_error.path
                errors.append(
                    Problem(
                        prop_error.code,
                        path if suffix == "" else f"{path}.{suffix}",
                        prop_error.message,
                    )
                )
        for key, value in entry.items():
            if key == "id" or key == "component":
                continue
            _walk_unknown_functions(value, f"{path}.{key}", errors)


def _is_binding_or_call(value: object) -> bool:
    return _is_record(value) and ("@path" in value or "@call" in value)


def _is_nonfinite_number(value: object) -> bool:
    return isinstance(value, float) and not math.isfinite(value)


def _check_nonfinite(value: object, path: str, errors: list[Problem]) -> None:
    """Refuse NaN/±Infinity anywhere a JSON packet cannot carry them.

    Number props and facets already refuse with ``bad_props``; those paths are
    skipped so the same value is not reported twice.
    """
    reported = {problem.path for problem in errors if problem.code == "bad_props"}
    _walk_nonfinite(value, path, errors, reported)


def _walk_nonfinite(value: object, path: str, errors: list[Problem], reported: set[str]) -> None:
    if _is_nonfinite_number(value):
        if path not in reported:
            errors.append(
                Problem(
                    "unsupported_schema",
                    path,
                    f"Non-finite number at {path} is not JSON",
                )
            )
        return
    if isinstance(value, list):
        for index, nested in enumerate(value):
            _walk_nonfinite(nested, f"{path}[{index}]", errors, reported)
        return
    if _is_record(value):
        for key, nested in value.items():
            _walk_nonfinite(nested, f"{path}.{key}", errors, reported)


def _is_facet_value(value: object) -> bool:
    if isinstance(value, bool):
        return True
    if isinstance(value, str):
        return True
    if isinstance(value, int):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    return False


def _is_record(value: object) -> bool:
    return isinstance(value, dict)


def _schema_label(raw: object) -> str:
    if not _is_record(raw):
        return type(raw).__name__
    if "schema" not in raw:
        return "missing"
    return str(raw.get("schema"))


def _walk(value: object) -> None:
    if isinstance(value, dict):
        for nested in value.values():
            _walk(nested)
        return
    if isinstance(value, list):
        for nested in value:
            _walk(nested)

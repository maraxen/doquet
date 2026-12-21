"""Envelope, tree, limits and URL checks for doquet/2 packets."""

from __future__ import annotations

import json
from typing import Any

from doquet.catalog import CATALOG_PATH
from doquet.packet_v2 import check_tree
from doquet.shell import MAX_PACKET_ITEMS
from doquet.v2.problems import Problem
from doquet.v2.urls import is_safe_url

_CATALOG_ID: str = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["id"]
_VIEW_TYPES = frozenset({"stack", "list", "board"})
_EPISTEMIC_MODES = frozenset({"blind", "triage"})
_NESTING_PREFIX = "nesting too deep"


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

    return errors


def _check_views(raw: dict[str, Any], errors: list[Problem]) -> None:
    views = raw.get("views")
    default_view = raw.get("default_view")
    if views is not None:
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
    facets = item.get("facets")
    if facets is not None:
        if not _is_record(facets):
            errors.append(
                Problem("unsupported_schema", f"{path}.facets", f'Item "{item_id}" facets must be an object')
            )
        else:
            for key, value in facets.items():
                if not _is_facet_value(value):
                    errors.append(
                        Problem(
                            "unsupported_schema",
                            f"{path}.facets.{key}",
                            f'Facet "{key}" value must be string, number or boolean',
                        )
                    )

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
    _check_urls(card, path, errors)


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


def _check_urls(card: list[Any], item_path: str, errors: list[Problem]) -> None:
    for index, entry in enumerate(card):
        if not _is_record(entry):
            continue
        if entry.get("component") != "OpenLink":
            continue
        path = f"{item_path}.card[{index}]"
        node_id = str(entry.get("id", index))
        if "url" not in entry or entry.get("url") is None:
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


def _is_binding_or_call(value: object) -> bool:
    return _is_record(value) and ("@path" in value or "@call" in value)


def _is_facet_value(value: object) -> bool:
    if isinstance(value, bool):
        return True
    if isinstance(value, str):
        return True
    if isinstance(value, int):
        return True
    if isinstance(value, float):
        return True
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

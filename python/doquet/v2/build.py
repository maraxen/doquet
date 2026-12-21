"""Typed builders for doquet/2 packets, items, views and A2UI cards."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Any, Literal

from doquet.catalog import CATALOG_PATH
from doquet.shell import _raise_v2_problems
from doquet.v2.catalog import function_args, function_names

_CATALOG_ID: str = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["id"]
_FUNCTION_NAMES = function_names()

__all__ = [
    "Bind",
    "Call",
    "Node",
    "card",
    "item",
    "packet",
    "view",
]


@dataclass(frozen=True)
class Node:
    """Opaque holder for one catalog component and its props."""

    component: str
    props: dict[str, Any]


def Bind(path: str) -> dict[str, str]:
    """Return an A2UI path binding."""
    return {"@path": path}


def Call(name: str, **args: Any) -> dict[str, Any]:
    """Return an A2UI function call.

    Unknown names, unknown arg names, and missing required args raise ``ValueError``.
    """
    if name not in _FUNCTION_NAMES:
        raise ValueError(f'Unknown function "{name}"')
    specs = function_args(name)
    unknown = [key for key in args if key not in specs]
    if unknown:
        raise ValueError(f'Unknown arg "{unknown[0]}" for function "{name}"')
    emitted = {key: value for key, value in args.items() if value is not None}
    missing = [
        arg for arg, spec in specs.items() if spec.get("required") is True and arg not in emitted
    ]
    if missing:
        raise ValueError(f'Function "{name}" is missing required arg "{missing[0]}"')
    return {"@call": name, "args": emitted}


def card(root: Node) -> list[dict[str, Any]]:
    """Flatten ``root`` to the A2UI component list.

    The root id is ``"root"``. Other ids are ``n1``, ``n2``, … in depth-first
    order. Reusing one ``Node`` instance raises ``ValueError``.
    """
    ordered: list[Node] = []
    seen: set[int] = set()

    def visit(node: Node) -> None:
        ident = id(node)
        if ident in seen:
            raise ValueError("Node instance used twice")
        seen.add(ident)
        ordered.append(node)
        for child in _child_nodes(node):
            visit(child)

    if not isinstance(root, Node):
        raise TypeError("card() root must be a Node")
    visit(root)

    ids: dict[int, str] = {id(ordered[0]): "root"}
    for index, node in enumerate(ordered[1:], start=1):
        ids[id(node)] = f"n{index}"

    flattened: list[dict[str, Any]] = []
    for node in ordered:
        entry: dict[str, Any] = {"id": ids[id(node)], "component": node.component}
        for key, value in node.props.items():
            if value is None:
                continue
            entry[key] = _emit_value(value, ids)
        flattened.append(entry)
    return flattened


def item(
    *,
    item_id: str,
    inputs_sha256: str,
    ruling: dict[str, Any],
    card: list[dict[str, Any]],
    data: dict[str, Any] | None = None,
    facets: dict[str, str | int | float | bool] | None = None,
) -> dict[str, Any]:
    """Return one packet item. Optional ``None`` fields are omitted.

    ``data`` is the exception: the packet contract requires it to be an object,
    so ``data=None`` emits ``"data": {}`` rather than omitting the key.
    """
    out: dict[str, Any] = {
        "item_id": item_id,
        "inputs_sha256": inputs_sha256,
        "ruling": ruling,
        "card": card,
        "data": {} if data is None else data,
    }
    if facets is not None:
        out["facets"] = facets
    return out


def view(
    id: str,
    type: Literal["stack", "list", "board"],
    *,
    group_by: str | None = None,
    sort_by: str | None = None,
    label: str | None = None,
) -> dict[str, Any]:
    """Return one view spec. Optional ``None`` fields are omitted."""
    out: dict[str, Any] = {"id": id, "type": type}
    if group_by is not None:
        out["group_by"] = group_by
    if sort_by is not None:
        out["sort_by"] = sort_by
    if label is not None:
        out["label"] = label
    return out


def packet(
    *,
    mode: Literal["blind", "triage"],
    items: list[dict[str, Any]],
    packet_id: str | None = None,
    views: list[dict[str, Any]] | None = None,
    default_view: str | None = None,
    title: str | None = None,
    origin: dict[str, Any] | None = None,
    created_at: str | None = None,
    sheet_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Return a validated v2 packet. Mints ``packet_id`` when it is omitted."""
    out: dict[str, Any] = {
        "schema": "doquet/2",
        "epistemic_mode": mode,
        "catalog": _CATALOG_ID,
        "a2ui_version": "1.0",
        "packet_id": packet_id if packet_id is not None else uuid.uuid4().hex,
        "items": items,
    }
    if views is not None:
        out["views"] = views
    if default_view is not None:
        out["default_view"] = default_view
    if title is not None:
        out["title"] = title
    if origin is not None:
        out["origin"] = origin
    if created_at is not None:
        out["created_at"] = created_at
    if sheet_items is not None:
        out["sheet_items"] = sheet_items
    _raise_v2_problems(out)
    return out


def _child_nodes(node: Node) -> list[Node]:
    children: list[Node] = []
    for value in node.props.values():
        if isinstance(value, Node):
            children.append(value)
        elif isinstance(value, list):
            for entry in value:
                if isinstance(entry, Node):
                    children.append(entry)
    return children


def _emit_value(value: object, ids: dict[int, str]) -> object:
    if isinstance(value, Node):
        return ids[id(value)]
    if isinstance(value, list):
        return [_emit_value(entry, ids) for entry in value]
    return value

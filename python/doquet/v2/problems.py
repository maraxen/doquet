"""Refuse codes and problem records for doquet.v2.validate."""

from __future__ import annotations

from dataclasses import dataclass

# Equals the TypeScript LoadErrorCode union.
REFUSE_CODES: frozenset[str] = frozenset(
    {
        "unsupported_schema",
        "unsupported_a2ui_version",
        "unknown_catalog",
        "ruling_in_data",
        "duplicate_id",
        "missing_root",
        "dangling_child",
        "cycle",
        "shared_child",
        "unknown_component",
        "unknown_function",
        "unknown_action",
        "reserved_prop",
        "bad_props",
        "key_collision",
        "swipe_collision",
        "bad_url",
        "bad_ruling",
        "blind_leak",
        "missing_packet_id",
        "duplicate_item",
        "duplicate_view",
        "bad_default_view",
        "nesting_too_deep",
        "too_many_items",
        "too_many_nodes",
        "packet_too_large",
    }
)


@dataclass(frozen=True)
class Problem:
    code: str
    path: str
    message: str

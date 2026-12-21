"""Prebuilt ruling shells and packet injection.

Ported from the packet-injection, blind-safety validation and forbidden-key
scan of the earlier private pages package. The forbidden key set is identical
to that package's ``FORBIDDEN_SHOW_KEYS``.
"""

from __future__ import annotations

import json
import re
import unicodedata
from importlib.resources import files
from pathlib import Path
from typing import Any, Literal

__all__ = [
    "FORBIDDEN_SHOW_KEYS",
    "RULING_SCHEMA_PATH",
    "PacketError",
    "assert_blind_safe",
    "find_forbidden_keys",
    "inject_packet",
    "shell_dir",
    "standalone_page",
]

ShellTarget = Literal["artifact", "site", "standalone"]
_TARGETS: tuple[str, ...] = ("artifact", "site", "standalone")

RULING_SCHEMA_PATH: Path = Path(__file__).parent / "schema" / "ruling.v1.json"

FORBIDDEN_SHOW_KEYS: frozenset[str] = frozenset(
    {
        "verdict",
        "tag",
        "severity",
        "hint",
        "relayed",
        "prediction",
        "predicted",
        "predicted_value",
        "quote",
        "judge_quote",
        "reason",
        "suggestion",
        "suggested",
        "suggested_action",
        "suggested_label",
        "suggested_value",
        "suggestion_reveal",
        "agent_guess",
        "is_probe",
        "probe",
        "detector_rules",
        "source",
        "label_source",
        "disagreement",
        "pattern_cluster",
        "judge_verdict",
        "check_prediction",
        "finding_id",
        "triage_meta",
        "candidates",
        "relayed_candidates",
        "open_count",
        "source_freshness",
        "freshness_state",
    }
)

_MARKER = re.compile(r'<script[^>]*\bid=["\']mrx-ruling-packet["\'][^>]*>[\s\S]*?</script>', re.I)


class PacketError(ValueError):
    """A ruling packet is refused: it is malformed or would leak blind-mode data."""


def shell_dir(target: ShellTarget) -> Path:
    """Return the directory holding the prebuilt shell for ``target``."""
    if target not in _TARGETS:
        raise ValueError(f"unknown shell target {target!r}; expected one of {', '.join(_TARGETS)}")
    return Path(str(files("doquet") / "shell" / target))


def fold_blind_key(key: str) -> str:
    """NFKC, strip Unicode format characters, then lowercase.

    Used for every v1 and v2 blind key comparison. ``str.lower`` matches
    JavaScript ``toLowerCase`` on the forbidden and identity key set.
    """
    nfkc = unicodedata.normalize("NFKC", key)
    stripped = "".join(ch for ch in nfkc if unicodedata.category(ch) != "Cf")
    return stripped.lower()


_REVIEWER_ANSWER_KEYS: frozenset[str] = frozenset({"quote", "note"})

# Packet JSON size cap for inject_packet / standalone_page (64 MiB).
MAX_PACKET_JSON_BYTES = 64 * 1024 * 1024
MAX_PACKET_ITEMS = 10_000
MAX_CARD_NODES_PER_ITEM = 1_000


def find_forbidden_keys(value: Any, *, prefix: str = "") -> list[str]:
    """Recursively return the paths of any keys in ``FORBIDDEN_SHOW_KEYS`` after fold."""
    hits: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            ks = str(k)
            path = f"{prefix}.{ks}" if prefix else ks
            if fold_blind_key(ks) in FORBIDDEN_SHOW_KEYS:
                hits.append(path)
            hits.extend(find_forbidden_keys(v, prefix=path))
    elif isinstance(value, list):
        for idx, elem in enumerate(value):
            hits.extend(find_forbidden_keys(elem, prefix=f"{prefix}[{idx}]"))
    return hits


def _find_forbidden_in_saved_answer(entry: Any, *, prefix: str) -> list[str]:
    """Scan a saved-answer entry, allowing ``quote`` and ``note`` inside ``answer``."""
    hits: list[str] = []
    if not isinstance(entry, dict):
        return find_forbidden_keys(entry, prefix=prefix)
    for k, v in entry.items():
        ks = str(k)
        path = f"{prefix}.{ks}" if prefix else ks
        if ks == "answer" and isinstance(v, dict):
            for ak, av in v.items():
                aks = str(ak)
                answer_path = f"{path}.{aks}"
                if fold_blind_key(aks) in _REVIEWER_ANSWER_KEYS:
                    if av is None or isinstance(av, str):
                        continue
                    hits.append(answer_path)
                    hits.extend(find_forbidden_keys(av, prefix=answer_path))
                    continue
                if fold_blind_key(aks) in FORBIDDEN_SHOW_KEYS:
                    hits.append(answer_path)
                hits.extend(find_forbidden_keys(av, prefix=answer_path))
            continue
        if fold_blind_key(ks) in FORBIDDEN_SHOW_KEYS:
            hits.append(path)
        hits.extend(find_forbidden_keys(v, prefix=path))
    return hits


_BLIND_ITEM_KEYS_REFUSED: frozenset[str] = frozenset({"is_probe", "subject_key"})
# Refused at any depth inside blind items, sheet items and saved answers, with any value
# (null included). Kept apart from FORBIDDEN_SHOW_KEYS; `seed` is top-level only.
_BLIND_IDENTITY_KEYS: frozenset[str] = frozenset({"subject_key", "client_id_map", "packet_salt"})
_BLIND_ANSWER_ENTRY_KEYS: frozenset[str] = frozenset(
    {"answer", "rewrite", "ruled_at", "rev", "epistemic_mode", "skipped", "ruling_id"}
)


def _find_keys(value: Any, keys: frozenset[str], *, prefix: str) -> list[str]:
    """Paths of every key whose casefolded name is in ``keys``, at any depth, value unchecked."""
    hits: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            ks = str(k)
            path = f"{prefix}.{ks}"
            if fold_blind_key(ks) in keys:
                hits.append(path)
            hits.extend(_find_keys(v, keys, prefix=path))
    elif isinstance(value, list):
        for idx, elem in enumerate(value):
            hits.extend(_find_keys(elem, keys, prefix=f"{prefix}[{idx}]"))
    return hits


def _assert_blind_safe_v2(packet: dict[str, Any]) -> None:
    """Structural tree check for every v2 item, plus blind leaks when the packet is blind."""
    from doquet.packet_v2 import check_tree, find_blind_leaks

    mode = packet.get("epistemic_mode")
    if mode is None:
        raise PacketError("epistemic_mode_mismatch: packet must set epistemic_mode explicitly")
    if mode not in ("blind", "triage"):
        raise PacketError(
            f"epistemic_mode_mismatch: epistemic_mode must be 'blind' or 'triage' (got {mode!r})"
        )
    try:
        problems: list[str] = []
        items = packet.get("items")
        if isinstance(items, list):
            if len(items) > MAX_PACKET_ITEMS:
                problems.append(
                    f"too_many_items: packet has {len(items)} items; at most {MAX_PACKET_ITEMS} are allowed"
                )
            for item in items:
                problems.extend(check_tree(item))
        if mode == "blind":
            problems.extend(find_blind_leaks(packet))
        if problems:
            raise PacketError(problems[0])
    except RecursionError:
        raise PacketError("nesting too deep") from None


def assert_blind_safe(packet: dict[str, Any]) -> None:
    """Fail closed when a blind-mode packet would expose data the reviewer must not see.

    The whole packet is scanned (items, sheet_items, answers, saved_answers, waivers,
    top level), not only each item's ``show``/``facets``. For a ``doquet/2`` packet the
    same scan covers every item key except ``card`` (the binding walk covers the card)
    and every top-level key except ``items``. ``inputs_sha256`` holds a hash *value*;
    the scan is over keys, so it is unaffected. A missing ``epistemic_mode`` is refused.
    """
    if isinstance(packet, dict) and packet.get("schema") == "doquet/2":
        _assert_blind_safe_v2(packet)
        return
    mode = packet.get("epistemic_mode")
    if mode is None:
        raise PacketError("epistemic_mode_mismatch: packet must set epistemic_mode explicitly")
    if mode not in ("blind", "triage"):
        raise PacketError(
            f"epistemic_mode_mismatch: epistemic_mode must be 'blind' or 'triage' (got {mode!r})"
        )
    items = packet.get("items")
    if isinstance(items, list) and len(items) > MAX_PACKET_ITEMS:
        raise PacketError(
            f"too_many_items: packet has {len(items)} items; at most {MAX_PACKET_ITEMS} are allowed"
        )
    if mode != "blind":
        return
    for forbidden_top in ("client_id_map", "packet_salt", "seed"):
        if packet.get(forbidden_top) is not None:
            raise PacketError(f"blind ruling packet must not expose {forbidden_top!r}")
    waivers = packet.get("waivers")
    if waivers is not None and not (isinstance(waivers, list) and not waivers):
        raise PacketError("forbidden_key: $.waivers must be absent or empty in blind mode")
    for key in ("items", "sheet_items"):
        raw_items = packet.get(key)
        if not isinstance(raw_items, list):
            continue
        for idx, item in enumerate(raw_items):
            if not isinstance(item, dict):
                raise PacketError(f"invalid_packet: $.{key}[{idx}] must be an object in blind mode")
            for item_key, item_val in item.items():
                folded = fold_blind_key(str(item_key))
                if folded in _BLIND_ITEM_KEYS_REFUSED or (folded == "triage_meta" and item_val is not None):
                    raise PacketError(
                        f"forbidden_key: $.{key}[{idx}].{item_key} must not be exposed in blind mode"
                    )
            identity = _find_keys(item, _BLIND_IDENTITY_KEYS, prefix=f"$.{key}[{idx}]")
            if identity:
                raise PacketError(
                    f"forbidden_key: blind item exposes identity keys at {sorted(set(identity))}"
                )
            client_id = item.get("client_id")
            item_id = item.get("item_id")
            has_client_id = isinstance(client_id, str) and client_id != ""
            has_item_id = isinstance(item_id, str) and item_id != ""
            if not (has_client_id or has_item_id):
                raise PacketError(
                    f"invalid_item: $.{key}[{idx}] needs a non-empty client_id or item_id in blind mode"
                )
    answers = packet.get("answers")
    if answers is not None:
        # Whole value, whatever its type: property names, lists and non-dict entries included.
        identity = _find_keys(answers, _BLIND_IDENTITY_KEYS, prefix="$.answers")
        if identity:
            raise PacketError(
                f"forbidden_key: blind answers expose identity keys at {sorted(set(identity))}"
            )
    if isinstance(answers, dict):
        for cid, entry in answers.items():
            if not isinstance(entry, dict):
                continue
            for entry_key in entry:
                if entry_key not in _BLIND_ANSWER_ENTRY_KEYS:
                    raise PacketError(
                        f"forbidden_key: $.answers.{cid}.{entry_key} is not an allowed answer key in blind mode"
                    )
    # `triage_meta: null` is the prior contract and stays allowed; non-null was refused above.
    scanned = dict(packet)
    for key in ("items", "sheet_items"):
        raw_items = packet.get(key)
        if isinstance(raw_items, list):
            scanned[key] = [
                {k: v for k, v in it.items() if not (fold_blind_key(str(k)) == "triage_meta" and v is None)}
                if isinstance(it, dict)
                else it
                for it in raw_items
            ]
    answers_for_scan = scanned.pop("answers", None)
    saved_for_scan = scanned.pop("saved_answers", None)
    leaked = find_forbidden_keys(scanned, prefix="$")
    if isinstance(answers_for_scan, dict):
        for cid, entry in answers_for_scan.items():
            leaked.extend(_find_forbidden_in_saved_answer(entry, prefix=f"$.answers.{cid}"))
    elif answers_for_scan is not None:
        leaked.extend(find_forbidden_keys(answers_for_scan, prefix="$.answers"))
    if isinstance(saved_for_scan, list):
        for idx, entry in enumerate(saved_for_scan):
            leaked.extend(_find_forbidden_in_saved_answer(entry, prefix=f"$.saved_answers[{idx}]"))
    elif saved_for_scan is not None:
        leaked.extend(find_forbidden_keys(saved_for_scan, prefix="$.saved_answers"))
    if leaked:
        raise PacketError(f"forbidden_key: blind packet leaks forbidden keys at {sorted(set(leaked))}")
    for key, value in packet.items():
        if key == "items":
            continue
        name = str(key)
        if fold_blind_key(name) in _BLIND_IDENTITY_KEYS:
            raise PacketError(f"forbidden_key: blind packet exposes identity key {name!r}")
        identity = _find_keys(value, _BLIND_IDENTITY_KEYS, prefix=f"$.{name}")
        if identity:
            raise PacketError(
                f"forbidden_key: blind packet exposes identity keys at {sorted(set(identity))}"
            )


def inject_packet(html: str, packet: dict[str, Any]) -> str:
    """Place ``packet`` into the ``mrx-ruling-packet`` JSON script tag of a shell page.

    Replaces the existing placeholder tag; if none exists, inserts one before ``</body>``
    (or at the end of the document). Blind-safety is checked first.
    """
    encoded_json = json.dumps(packet, sort_keys=True)
    if len(encoded_json.encode("utf-8")) > MAX_PACKET_JSON_BYTES:
        raise PacketError("packet_too_large: packet JSON exceeds 64 MiB")
    assert_blind_safe(packet)
    encoded = (
        encoded_json
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )
    tag = f'<script type="application/json" id="mrx-ruling-packet">{encoded}</script>'
    if _MARKER.search(html):
        return _MARKER.sub(lambda _m: tag, html, count=1)
    idx = html.lower().rfind("</body>")
    if idx != -1:
        return f"{html[:idx]}{tag}{html[idx:]}"
    return f"{html}{tag}"


def standalone_page(packet: dict[str, Any]) -> str:
    """Return the self-contained ruling page with ``packet`` injected."""
    html = (shell_dir("standalone") / "ruling.html").read_text(encoding="utf-8")
    return inject_packet(html, packet)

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
from typing import Any, Iterable, Literal

__all__ = [
    "FORBIDDEN_SHOW_KEYS",
    "RULING_V2_SCHEMA_PATH",
    "PacketError",
    "assert_blind_safe",
    "find_forbidden_keys",
    "inject_packet",
    "shell_dir",
    "standalone_page",
]

ShellTarget = Literal["artifact", "site", "standalone"]
_TARGETS: tuple[str, ...] = ("artifact", "site", "standalone")

RULING_V2_SCHEMA_PATH: Path = Path(__file__).parent / "schema" / "ruling.v2.json"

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
        "predicted_label",
        "judge_reason",
        "model_verdict",
        "prior_verdict",
        "suggested_answer",
        "suggestion_text",
        "agent_suggestion",
    }
)

_MARKER = re.compile(r'<script[^>]*\bid=["\']mrx-ruling-packet["\'][^>]*>[\s\S]*?</script>', re.I)


class PacketError(ValueError):
    """A ruling packet is refused: it is malformed or would leak blind-mode data."""


OLD_PACKET_REFUSAL = (
    "ruling.v1 packets are no longer supported; doquet 0.3.x is the last release "
    "that reads them. See https://github.com/maraxen/doquet#moving-from-rulingv1"
)


def _is_old_packet(packet: dict[str, Any]) -> bool:
    """Old means schema_version == ruling.v1, or no schema and an items list."""
    if packet.get("schema_version") == "ruling.v1":
        return True
    schema = packet.get("schema")
    if schema is None or schema == "":
        return isinstance(packet.get("items"), list)
    return False


def _refuse_if_not_v2(packet: dict[str, Any]) -> None:
    if packet.get("schema") == "doquet/2":
        return
    if _is_old_packet(packet):
        raise PacketError(OLD_PACKET_REFUSAL)
    schema = packet.get("schema")
    label = "missing" if schema is None else str(schema)
    raise PacketError(f'unsupported_schema: Unsupported schema "{label}"; expected "doquet/2"')


def shell_dir(target: ShellTarget) -> Path:
    """Return the directory holding the prebuilt shell for ``target``."""
    if target not in _TARGETS:
        raise ValueError(f"unknown shell target {target!r}; expected one of {', '.join(_TARGETS)}")
    return Path(str(files("doquet") / "shell" / target))


# Default_Ignorable_Code_Point outside category Cf, which unicodedata does not expose.
# Kept equal to fixtures/ruling/default-ignorable.json, which the TypeScript tests check too.
_DEFAULT_IGNORABLE_RANGES: tuple[tuple[int, int], ...] = (
    (0x034F, 0x034F),
    (0x115F, 0x1160),
    (0x17B4, 0x17B5),
    (0x180B, 0x180D),
    (0x180F, 0x180F),
    (0x2065, 0x2065),
    (0x3164, 0x3164),
    (0xFE00, 0xFE0F),
    (0xFFA0, 0xFFA0),
    (0xFFF0, 0xFFF8),
    (0xE0000, 0xE0000),
    (0xE0002, 0xE001F),
    (0xE0080, 0xE0FFF),
)


# Categories JavaScript's \p{Cc} and \p{Z} cover: controls, space, and line and paragraph separators.
_BLANK_CATEGORIES: frozenset[str] = frozenset({"Cc", "Zs", "Zl", "Zp"})
# U+2800 BRAILLE PATTERN BLANK: category So, but it shows nothing.
_BRAILLE_BLANK = 0x2800


def _shows_nothing(ch: str) -> bool:
    """True for characters the blind fold strips. Must match ``\\p{Cf}``, ``\\p{Default_Ignorable_Code_Point}``,
    ``\\p{Cc}``, ``\\p{Z}`` and U+2800 in src/ruling/blind-filter.ts (see fixtures/ruling/blind-fold-ranges.json).

    The ASCII path does not return early: space and the control characters are stripped too.
    """
    category = unicodedata.category(ch)
    if category in _BLANK_CATEGORIES or ord(ch) == _BRAILLE_BLANK:
        return True
    if ch.isascii():
        return False
    code = ord(ch)
    return category == "Cf" or any(first <= code <= last for first, last in _DEFAULT_IGNORABLE_RANGES)


def fold_blind_key(key: str) -> str:
    """NFKC, strip characters that show nothing, then lowercase.

    Used for every blind key comparison. ``str.lower`` matches
    JavaScript ``toLowerCase`` on the forbidden and identity key set.
    Mirrors ``foldBlindKey`` in src/ruling/blind-filter.ts.
    """
    nfkc = unicodedata.normalize("NFKC", key)
    stripped = "".join(ch for ch in nfkc if not _shows_nothing(ch))
    return stripped.lower()


# The separators the loose match drops: every ASCII character that is not a letter or digit, plus
# U+2010 to U+2015 and U+2212. A fixed list, not a Unicode category, so Python and the browser
# cannot differ. Mirrors LOOSE_SEPARATORS in src/ruling/blind-filter.ts.
_LOOSE_SEPARATORS: frozenset[str] = frozenset(
    [chr(code) for code in range(0x80) if not chr(code).isalnum()]
    + ["\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212"]
)


def loose_blind_key(key: str) -> str:
    """``fold_blind_key`` with the separators dropped. Used for forbidden, identity and top-level names.

    ``suggestedLabel``, ``suggested-label`` and ``suggested label`` all give ``suggestedlabel``.
    Mirrors ``looseBlindKey`` in src/ruling/blind-filter.ts.
    """
    return "".join(ch for ch in fold_blind_key(key) if ch not in _LOOSE_SEPARATORS)


def loose_name_set(names: Iterable[str]) -> frozenset[str]:
    """Names prepared for ``loose_blind_key`` lookups, the same fold as the keys they are compared with."""
    return frozenset(loose_blind_key(name) for name in names)


# A set of names in two forms: exact (compared with fold_blind_key, for keys that are data) and
# loose (compared with loose_blind_key, for field names). Mirrors NameSet in blind-filter.ts.
NameSet = tuple[frozenset[str], frozenset[str]]


def name_set(names: Iterable[str]) -> NameSet:
    exact = frozenset(names)
    return exact, loose_name_set(exact)


def exact_key_objects(packet: Any) -> set[int]:
    """ids of the objects whose direct keys are data, found by place in the packet.

    Item ids are the keys of ``revs``, ``answers`` and ``saved_answers``; tag names are the keys of a
    saved answer's ``answer.tags``; option values are the keys of an item's ``ruling.labels``.
    Arrays are transparent. Mirrors exactKeyObjects in src/ruling/blind-filter.ts.
    """
    out: set[int] = set()
    if not isinstance(packet, dict):
        return out

    def add(value: Any) -> None:
        if isinstance(value, dict):
            out.add(id(value))

    add(packet.get("revs"))
    add(packet.get("answers"))
    add(packet.get("saved_answers"))
    for container in (packet.get("answers"), packet.get("saved_answers")):
        if isinstance(container, dict):
            entries: list[Any] = list(container.values())
        elif isinstance(container, list):
            entries = container
        else:
            entries = []
        for entry in entries:
            if isinstance(entry, dict) and isinstance(entry.get("answer"), dict):
                add(entry["answer"].get("tags"))
    items = packet.get("items")
    if isinstance(items, list):
        for item in items:
            ruling = item.get("ruling") if isinstance(item, dict) else None
            if isinstance(ruling, dict):
                add(ruling.get("labels"))
    return out


def name_hit(names: NameSet, parent: dict, key: str, data: set[int]) -> bool:
    """Whether ``key``, a key of ``parent``, names an entry of ``names``: exact for a data object."""
    exact, loose = names
    if id(parent) in data:
        return fold_blind_key(key) in exact
    return loose_blind_key(key) in loose


FORBIDDEN_NAMES: NameSet = name_set(FORBIDDEN_SHOW_KEYS)


# Packet JSON size cap for inject_packet / standalone_page (64 MiB).
MAX_PACKET_JSON_BYTES = 64 * 1024 * 1024
MAX_PACKET_ITEMS = 10_000
MAX_CARD_NODES_PER_ITEM = 1_000


def find_forbidden_keys(value: Any, *, prefix: str = "", _data: set[int] | None = None) -> list[str]:
    """Return the paths of keys in ``FORBIDDEN_SHOW_KEYS``. Data keys (see ``exact_key_objects``) are
    compared exactly, every other key with the loose match."""
    data = exact_key_objects(value) if _data is None else _data
    hits: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            ks = str(k)
            path = f"{prefix}.{ks}" if prefix else ks
            if name_hit(FORBIDDEN_NAMES, value, ks, data):
                hits.append(path)
            hits.extend(find_forbidden_keys(v, prefix=path, _data=data))
    elif isinstance(value, list):
        for idx, elem in enumerate(value):
            hits.extend(find_forbidden_keys(elem, prefix=f"{prefix}[{idx}]", _data=data))
    return hits


# Refused at any depth inside blind items, sheet items and saved answers, with any value
# (null included). Kept apart from FORBIDDEN_SHOW_KEYS; `seed` is top-level only.
_BLIND_IDENTITY_KEYS: frozenset[str] = frozenset({"subject_key", "client_id_map", "packet_salt"})
_BLIND_IDENTITY_NAMES: NameSet = name_set(_BLIND_IDENTITY_KEYS)


def _raise_v2_problems(packet: dict[str, Any]) -> None:
    """Run the full v2 validator and raise PacketError on the first problem."""
    from doquet.v2 import validate

    try:
        problems = validate(packet)
    except RecursionError:
        raise PacketError("nesting too deep") from None
    if not problems:
        return
    first = problems[0]
    count = len(problems)
    noun = "problem" if count == 1 else "problems"
    raise PacketError(f"{first.code}: {first.message} ({count} {noun})")


def _assert_blind_safe_v2(packet: dict[str, Any]) -> None:
    """epistemic_mode pre-check, then the full v2 validator."""
    mode = packet.get("epistemic_mode")
    if mode is None:
        raise PacketError("epistemic_mode_mismatch: packet must set epistemic_mode explicitly")
    if mode not in ("blind", "triage"):
        raise PacketError(
            f"epistemic_mode_mismatch: epistemic_mode must be 'blind' or 'triage' (got {mode!r})"
        )
    _raise_v2_problems(packet)


def assert_blind_safe(packet: dict[str, Any]) -> None:
    """Fail closed when a blind-mode packet would expose data the reviewer must not see.

    The whole packet is scanned (items, sheet_items, answers, saved_answers, waivers,
    top level), not only each item's ``show``/``facets``. For a ``doquet/2`` packet the
    same scan covers every item key except ``card`` (the binding walk covers the card)
    and every top-level key except ``items``. ``inputs_sha256`` holds a hash *value*;
    the scan is over keys, so it is unaffected. A missing ``epistemic_mode`` is refused.
    """
    if not isinstance(packet, dict):
        raise PacketError("invalid_packet: packet must be an object")
    _refuse_if_not_v2(packet)
    _assert_blind_safe_v2(packet)


def inject_packet(html: str, packet: dict[str, Any]) -> str:
    """Place ``packet`` into the ``mrx-ruling-packet`` JSON script tag of a shell page.

    Replaces the existing placeholder tag; if none exists, inserts one before ``</body>``
    (or at the end of the document). The size limit and blind safety are checked first.
    """
    encoded_json = json.dumps(packet, sort_keys=True)
    # json.dumps writes ASCII, so characters are bytes; each escape below turns one byte into six.
    escapes = sum(encoded_json.count(ch) for ch in "<>&")
    if len(encoded_json) + 5 * escapes > MAX_PACKET_JSON_BYTES:
        raise PacketError("packet_too_large: packet JSON exceeds 64 MiB after HTML escaping")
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

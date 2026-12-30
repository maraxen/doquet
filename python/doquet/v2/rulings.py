"""Ruling helpers that emit v2 ruling dicts matching v1 answer specs."""

from __future__ import annotations

from typing import Any, Literal

NoteRequirement = Literal["none", "optional", "required"]

_DEFAULT_CLASSIFY_OPTIONS = ("fixed", "false_positive", "accepted")

__all__ = [
    "ack",
    "approve",
    "binary",
    "choice",
    "classify",
    "conflict",
    "preview",
    "tags",
]


def _put(out: dict[str, Any], key: str, value: object) -> None:
    if value is not None:
        out[key] = value


def _humanise(value: str) -> str:
    text = value.replace("_", " ").strip()
    if text == "":
        return text
    return text[0].upper() + text[1:]


def _label_for(
    value: str,
    labels: dict[str, str] | None,
    *,
    binary_present_absent: bool = False,
) -> str:
    if labels is not None:
        explicit = labels.get(value)
        if isinstance(explicit, str) and explicit.strip() != "":
            return explicit.strip()
    if binary_present_absent:
        if value == "present":
            return "Yes, defect present"
        if value == "absent":
            return "No, absent"
    return _humanise(value)


def _swipe_of(swipe: dict[str, str] | None, value: str) -> str | None:
    if swipe is None:
        return None
    if swipe.get("left") == value:
        return "left"
    if swipe.get("right") == value:
        return "right"
    return None


def _choice_entry(
    value: str,
    label: str,
    *,
    key: str | None = None,
    swipe: str | None = None,
    detail: object = None,
) -> dict[str, Any]:
    entry: dict[str, Any] = {"value": value, "label": label}
    if key is not None:
        entry["key"] = key
    if swipe is not None:
        entry["swipe"] = swipe
    if detail is not None:
        # Passed through unchanged, so a bad value is refused by the validator and not dropped here.
        entry["detail"] = detail
    return entry


def _check_details(details: dict[str, str] | None, values: list[str]) -> dict[str, str]:
    """Return ``details`` after refusing a key that names no option."""
    if not details:
        return {}
    unknown = sorted(name for name in details if name not in values)
    if unknown:
        raise ValueError(f"details name no option: {', '.join(unknown)}")
    return details


def _display_fields(
    out: dict[str, Any],
    *,
    labels: dict[str, str] | None,
    swipe: dict[str, str] | None,
    irreversible: list[str] | None,
) -> None:
    _put(out, "labels", labels)
    _put(out, "swipe", swipe)
    _put(out, "irreversible", irreversible)


def ack(
    actions: list[str] | None = None,
    *,
    labels: dict[str, str] | None = None,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    feedback_kind: Literal["general", "algedonic"] | None = None,
    batch_kind: Literal["promote_relayed", "ack", "classify"] | None = None,
    needs_quote: bool | None = None,
    flow_lock: bool | None = None,
    require_note: bool = False,
    note: NoteRequirement | None = None,
    note_required_for: list[str] | None = None,
    fields_required_for: dict[str, list[str]] | None = None,
) -> dict[str, Any]:
    """Return a v2 ack ruling. Fields match v1 ``AckAnswerSpec``."""
    out: dict[str, Any] = {"kind": "ack"}
    _put(out, "actions", actions)
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "feedback_kind", feedback_kind)
    _put(out, "batch_kind", batch_kind)
    _put(out, "needs_quote", needs_quote)
    _put(out, "flow_lock", flow_lock)
    if require_note and note is not None and note != "required":
        raise ValueError('require_note=True conflicts with note other than "required"')
    if require_note:
        out["require_note"] = True
        if note is None:
            note = "required"
    _put(out, "note", note)
    _put(out, "note_required_for", note_required_for)
    _put(out, "fields_required_for", fields_required_for)
    return out


def approve(
    actions: list[str] | None = None,
    *,
    labels: dict[str, str] | None = None,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    candidates: list[dict[str, Any]] | None = None,
    allow_dismiss: bool | None = None,
    note: NoteRequirement | None = None,
    note_required_for: list[str] | None = None,
    fields_required_for: dict[str, list[str]] | None = None,
) -> dict[str, Any]:
    """Return a v2 approve ruling. Fields match v1 ``ApproveAnswerSpec``."""
    out: dict[str, Any] = {"kind": "approve"}
    _put(out, "actions", actions)
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "candidates", candidates)
    _put(out, "allow_dismiss", allow_dismiss)
    _put(out, "note", note)
    _put(out, "note_required_for", note_required_for)
    _put(out, "fields_required_for", fields_required_for)
    return out


def binary(
    positive: str,
    negative: str,
    *,
    labels: dict[str, str] | None = None,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    note: NoteRequirement | None = None,
    note_required_for: list[str] | None = None,
    details: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Return a choice ruling that carries ``positive`` and ``negative``.

    Keeping those two fields is what makes the page save the binary payload
    ``{value}``. ``details={value: text}`` sets a detail line per option.
    """
    present_absent = positive == "present" and negative == "absent"
    detail_map = _check_details(details, [positive, negative])
    choices = [
        _choice_entry(
            positive,
            _label_for(positive, labels, binary_present_absent=present_absent),
            key="y",
            swipe=_swipe_of(swipe, positive),
            detail=detail_map.get(positive),
        ),
        _choice_entry(
            negative,
            _label_for(negative, labels, binary_present_absent=present_absent),
            key="n",
            swipe=_swipe_of(swipe, negative),
            detail=detail_map.get(negative),
        ),
    ]
    out: dict[str, Any] = {
        "kind": "choice",
        "choices": choices,
        "positive": positive,
        "negative": negative,
    }
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "note", note)
    _put(out, "note_required_for", note_required_for)
    return out


def choice(
    choices: list[str] | list[dict[str, Any]],
    *,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    labels: dict[str, str] | None = None,
    note: NoteRequirement | None = None,
    note_required_for: list[str] | None = None,
    details: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Return a v2 choice ruling. ``choices`` are raw values or choice objects.

    A choice object may carry ``detail``; ``details={value: text}`` sets it per option
    and wins over an object's own ``detail``. A key that names no option raises ValueError.
    """
    choices = list(choices)
    values = [str(entry["value"]) if not isinstance(entry, str) else entry for entry in choices]
    detail_map = _check_details(details, values)
    built: list[dict[str, Any]] = []
    for entry in choices:
        if isinstance(entry, str):
            value = entry
            label = _label_for(value, labels)
            key = None
            entry_swipe = _swipe_of(swipe, value)
            entry_detail = None
        else:
            value = str(entry["value"])
            raw_label = entry.get("label")
            label = raw_label if isinstance(raw_label, str) and raw_label != "" else _label_for(value, labels)
            key = entry.get("key") if isinstance(entry.get("key"), str) else None
            raw_swipe = entry.get("swipe")
            entry_swipe = raw_swipe if raw_swipe in ("left", "right") else _swipe_of(swipe, value)
            entry_detail = entry.get("detail")
        if value in detail_map:
            entry_detail = detail_map[value]
        built.append(_choice_entry(value, label, key=key, swipe=entry_swipe, detail=entry_detail))
    out: dict[str, Any] = {"kind": "choice", "choices": built}
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "note", note)
    _put(out, "note_required_for", note_required_for)
    return out


def classify(
    options: list[str] | None = None,
    *,
    labels: dict[str, str] | None = None,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    note: NoteRequirement | None = None,
    note_required_for: list[str] | None = None,
    details: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Return a choice ruling that carries ``options``.

    Keeping ``options`` is what makes the page save ``{classification}``.
    ``details={value: text}`` sets a detail line per option.
    """
    values = list(options) if options else list(_DEFAULT_CLASSIFY_OPTIONS)
    detail_map = _check_details(details, values)
    choices = [
        _choice_entry(
            value,
            _label_for(value, labels),
            swipe=_swipe_of(swipe, value),
            detail=detail_map.get(value),
        )
        for value in values
    ]
    out: dict[str, Any] = {"kind": "choice", "choices": choices, "options": values}
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "note", note)
    _put(out, "note_required_for", note_required_for)
    return out


def conflict(
    *,
    tags: list[str] | None = None,
    severities: list[str] | None = None,
    allow_rewrite: bool | None = None,
    default_verdicts: dict[str, str] | None = None,
    default_rewrite: str | None = None,
    labels: dict[str, str] | None = None,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    note: NoteRequirement | None = None,
    candidates: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Return a v2 conflict ruling. Fields match v1 ``ConflictChoiceAnswerSpec``."""
    out: dict[str, Any] = {"kind": "conflict"}
    _put(out, "tags", tags)
    _put(out, "severities", severities)
    _put(out, "allow_rewrite", allow_rewrite)
    _put(out, "default_verdicts", default_verdicts)
    _put(out, "default_rewrite", default_rewrite)
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "note", note)
    _put(out, "candidates", candidates)
    return out


def preview(
    *,
    command: str | None = None,
    read_only: bool = False,
    note: NoteRequirement | None = None,
) -> dict[str, Any]:
    """Return a v2 preview ruling. ``command`` matches v1. ``read_only`` is accepted and has no effect on the page."""
    out: dict[str, Any] = {"kind": "preview"}
    _put(out, "command", command)
    if read_only:
        out["read_only"] = True
    _put(out, "note", note)
    return out


def tags(
    tags: list[str],
    severities: list[str],
    *,
    allow_rewrite: bool | None = None,
    default_verdicts: dict[str, str] | None = None,
    default_rewrite: str | None = None,
    labels: dict[str, str] | None = None,
    swipe: dict[str, str] | None = None,
    irreversible: list[str] | None = None,
    note: NoteRequirement | None = None,
) -> dict[str, Any]:
    """Return a v2 tags ruling. Fields match v1 ``TagsAnswerSpec``."""
    out: dict[str, Any] = {
        "kind": "tags",
        "tags": tags,
        "severities": severities,
    }
    _put(out, "allow_rewrite", allow_rewrite)
    _put(out, "default_verdicts", default_verdicts)
    _put(out, "default_rewrite", default_rewrite)
    _display_fields(out, labels=labels, swipe=swipe, irreversible=irreversible)
    _put(out, "note", note)
    return out

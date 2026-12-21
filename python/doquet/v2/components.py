"""Generated — do not edit. Produced by scripts/gen-py-components.mjs."""

from __future__ import annotations

from typing import Any

from doquet.v2.build import Node

__all__ = ["Card", "Column", "Row", "Section", "Divider", "Text", "Markdown", "Quote", "Code", "Diff", "Image", "Metric", "Tags", "Evidence", "Suggestion", "Reveal", "Choices", "OpenLink", "Copy", "TagVerdicts", "ProseRewrite", "ConflictSides", "Candidates", "CommandPreview", "Waivers"]


def Card(
    *,
    title: str | dict | None = None,
    children: list[Node] | None = None,
) -> Node:
    props: dict[str, Any] = {}
    if title is not None:
        props["title"] = title
    if children is not None:
        props["children"] = children
    return Node("Card", props)


def Column(
    *,
    children: list[Node],
) -> Node:
    props: dict[str, Any] = {}
    props["children"] = children
    return Node("Column", props)


def Row(
    *,
    children: list[Node],
) -> Node:
    props: dict[str, Any] = {}
    props["children"] = children
    return Node("Row", props)


def Section(
    *,
    title: str | dict,
    children: list[Node] | None = None,
) -> Node:
    props: dict[str, Any] = {}
    props["title"] = title
    if children is not None:
        props["children"] = children
    return Node("Section", props)


def Divider() -> Node:
    return Node("Divider", {})


def Text(
    *,
    text: str | dict,
) -> Node:
    props: dict[str, Any] = {}
    props["text"] = text
    return Node("Text", props)


def Markdown(
    *,
    text: str | dict,
) -> Node:
    props: dict[str, Any] = {}
    props["text"] = text
    return Node("Markdown", props)


def Quote(
    *,
    text: str | dict,
    cite: str | dict | None = None,
) -> Node:
    props: dict[str, Any] = {}
    props["text"] = text
    if cite is not None:
        props["cite"] = cite
    return Node("Quote", props)


def Code(
    *,
    text: str | dict,
    language: str | None = None,
) -> Node:
    props: dict[str, Any] = {}
    props["text"] = text
    if language is not None:
        props["language"] = language
    return Node("Code", props)


def Diff(
    *,
    before: str | dict,
    after: str | dict,
) -> Node:
    props: dict[str, Any] = {}
    props["before"] = before
    props["after"] = after
    return Node("Diff", props)


def Image(
    *,
    src: str | dict,
    alt: str | dict,
    targetWidthPx: int | float | None = None,
) -> Node:
    props: dict[str, Any] = {}
    props["src"] = src
    props["alt"] = alt
    if targetWidthPx is not None:
        props["targetWidthPx"] = targetWidthPx
    return Node("Image", props)


def Metric(
    *,
    label: str | dict,
    value: Any,
    unit: str | dict | None = None,
) -> Node:
    props: dict[str, Any] = {}
    props["label"] = label
    props["value"] = value
    if unit is not None:
        props["unit"] = unit
    return Node("Metric", props)


def Tags(
    *,
    values: Any,
) -> Node:
    props: dict[str, Any] = {}
    props["values"] = values
    return Node("Tags", props)


def Evidence(
    *,
    items: Any,
) -> Node:
    props: dict[str, Any] = {}
    props["items"] = items
    return Node("Evidence", props)


def Suggestion(
    *,
    value: str | dict,
    text: str | dict | None = None,
) -> Node:
    props: dict[str, Any] = {}
    props["value"] = value
    if text is not None:
        props["text"] = text
    return Node("Suggestion", props)


def Reveal(
    *,
    when: bool | dict,
    child: Node | str,
) -> Node:
    props: dict[str, Any] = {}
    props["when"] = when
    props["child"] = child
    return Node("Reveal", props)


def Choices() -> Node:
    return Node("Choices", {})


def OpenLink(
    *,
    url: str | dict,
    label: str | dict,
) -> Node:
    props: dict[str, Any] = {}
    props["url"] = url
    props["label"] = label
    return Node("OpenLink", props)


def Copy(
    *,
    text: str | dict,
    label: str | dict,
) -> Node:
    props: dict[str, Any] = {}
    props["text"] = text
    props["label"] = label
    return Node("Copy", props)


def TagVerdicts() -> Node:
    return Node("TagVerdicts", {})


def ProseRewrite() -> Node:
    return Node("ProseRewrite", {})


def ConflictSides() -> Node:
    return Node("ConflictSides", {})


def Candidates() -> Node:
    return Node("Candidates", {})


def CommandPreview() -> Node:
    return Node("CommandPreview", {})


def Waivers(
    *,
    items: Any | None = None,
) -> Node:
    props: dict[str, Any] = {}
    if items is not None:
        props["items"] = items
    return Node("Waivers", props)

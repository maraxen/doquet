"""Tests for the doquet.v2 packet builder."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from doquet.shell import PacketError
from doquet.v2 import Bind, Call, Card, Text, card, item, packet, validate, view

REPO_ROOT = Path(__file__).resolve().parents[2]
LOAD_TS = REPO_ROOT / "src" / "ruling" / "v2" / "load.ts"
CHECK_PACKET = REPO_ROOT / "scripts" / "check-packet.mjs"
SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"


def _none_paths(value: object, path: str = "$") -> list[str]:
    found: list[str] = []
    if value is None:
        found.append(path)
        return found
    if isinstance(value, dict):
        for key, nested in value.items():
            found.extend(_none_paths(nested, f"{path}.{key}"))
        return found
    if isinstance(value, list):
        for index, nested in enumerate(value):
            found.extend(_none_paths(nested, f"{path}[{index}]"))
    return found


def _minimal_item(**overrides: object) -> dict:
    payload: dict = {
        "item_id": "item-1",
        "inputs_sha256": SHA,
        "ruling": {"kind": "ack"},
        "card": card(Text(text="Hello")),
        "data": {"item": {"title": "A card"}},
    }
    payload.update(overrides)
    return item(**payload)  # type: ignore[arg-type]


def test_minimal_packet_validates() -> None:
    built = packet(mode="triage", items=[_minimal_item()])
    assert validate(built) == []
    assert built["schema"] == "doquet/2"
    assert built["epistemic_mode"] == "triage"
    assert built["a2ui_version"] == "1.0"
    assert built["catalog"] == "https://github.com/maraxen/doquet/catalogs/ruling/v1"


def test_packet_id_minted_when_absent() -> None:
    first = packet(mode="triage", items=[_minimal_item()])
    second = packet(mode="triage", items=[_minimal_item()])
    assert isinstance(first["packet_id"], str) and first["packet_id"] != ""
    assert isinstance(second["packet_id"], str) and second["packet_id"] != ""
    assert first["packet_id"] != second["packet_id"]


def test_card_root_and_ids_deterministic() -> None:
    tree = Card(children=[Text(text="a"), Text(text="b")])
    first = card(tree)
    second = card(Card(children=[Text(text="a"), Text(text="b")]))
    assert first[0]["id"] == "root"
    assert [node["id"] for node in first] == ["root", "n1", "n2"]
    assert first[0]["children"] == ["n1", "n2"]
    assert [node["id"] for node in second] == ["root", "n1", "n2"]
    nested = card(Card(children=[Card(children=[Text(text="leaf")])]))
    assert [node["id"] for node in nested] == ["root", "n1", "n2"]
    assert nested[0]["children"] == ["n1"]
    assert nested[1]["children"] == ["n2"]


def test_shared_node_raises() -> None:
    shared = Text(text="once")
    with pytest.raises(ValueError):
        card(Card(children=[shared, shared]))


def test_unknown_function_in_call_raises() -> None:
    with pytest.raises(ValueError):
        Call("notACatalogFunction")


def test_call_unknown_arg_name_raises() -> None:
    with pytest.raises(ValueError, match="rulng"):
        Call("isRuled", rulng={"@path": "/ruling"})


def test_call_missing_required_arg_raises() -> None:
    with pytest.raises(ValueError, match="value"):
        Call("not")
    with pytest.raises(ValueError, match="value"):
        Call("isRuledAs")
    with pytest.raises(ValueError, match="values"):
        Call("and")


def test_bind_and_call_emit_shapes() -> None:
    assert Bind("/item/title") == {"@path": "/item/title"}
    assert Call("isRuled") == {"@call": "isRuled", "args": {}}
    assert Call("not", value=True) == {"@call": "not", "args": {"value": True}}
    built = card(Text(text=Bind("/item/title")))
    assert built[0]["text"] == {"@path": "/item/title"}


def test_optional_none_is_omitted() -> None:
    built = packet(
        mode="blind",
        items=[
            item(
                item_id="item-1",
                inputs_sha256=SHA,
                ruling={"kind": "ack"},
                card=card(Card(children=[Text(text="Hello")])),
                data={"item": {"title": "A card"}},
            )
        ],
    )
    assert _none_paths(built) == []
    assert "views" not in built
    assert "default_view" not in built
    assert "title" not in built
    assert "origin" not in built
    assert "created_at" not in built
    assert "sheet_items" not in built
    assert "facets" not in built["items"][0]
    root = built["items"][0]["card"][0]
    assert "title" not in root

    with_views = packet(
        mode="triage",
        items=[_minimal_item()],
        views=[view("queue", "list")],
        default_view="queue",
    )
    assert _none_paths(with_views) == []
    assert "group_by" not in with_views["views"][0]
    assert "sort_by" not in with_views["views"][0]
    assert "label" not in with_views["views"][0]


def test_item_without_data_validates() -> None:
    built_item = item(
        item_id="a",
        inputs_sha256=SHA,
        ruling={"kind": "ack"},
        card=card(Text(text="Hello")),
    )
    built = packet(mode="triage", items=[built_item])
    assert validate(built) == []
    assert built["items"][0]["data"] == {}


def test_packet_error_uses_shell_format() -> None:
    with pytest.raises(PacketError, match=r"unsupported_schema: .+ \(1 problem\)"):
        packet(
            mode="triage",
            items=[
                item(
                    item_id="",
                    inputs_sha256=SHA,
                    ruling={"kind": "ack"},
                    card=card(Text(text="Hello")),
                    data={},
                )
            ],
        )


def test_builder_output_loads_in_page(tmp_path: Path) -> None:
    if shutil.which("bun") is None or not LOAD_TS.is_file():
        pytest.skip("bun or TypeScript loader sources are absent")
    built = packet(
        mode="triage",
        items=[
            item(
                item_id="item-1",
                inputs_sha256=SHA,
                ruling={"kind": "ack"},
                card=card(Card(title=Bind("/item/title"), children=[Text(text=Bind("/item/body"))])),
                data={"item": {"title": "A card", "body": "Body text"}},
            )
        ],
        packet_id="pkt-builder",
    )
    out = tmp_path / "packet.json"
    out.write_text(json.dumps(built), encoding="utf-8")
    result = subprocess.run(
        ["bun", "run", str(CHECK_PACKET), str(out)],
        cwd=REPO_ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0
    printed = result.stdout.strip().splitlines()[-1]
    assert printed == "true"

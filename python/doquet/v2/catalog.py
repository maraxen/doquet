"""Ruling catalog loader and prop checks for doquet v2 packets."""

from __future__ import annotations

import json
import math
from typing import Any

from doquet.catalog import CATALOG_PATH
from doquet.v2.problems import Problem

_RESERVED_KEYS = frozenset({"id", "component", "action"})

_CATALOG: dict[str, Any] = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
_COMPONENTS: dict[str, Any] = _CATALOG["components"]
_FUNCTIONS: dict[str, Any] = _CATALOG["functions"]


def component_names() -> frozenset[str]:
    """Return the catalog component names."""
    return frozenset(_COMPONENTS)


def function_names() -> frozenset[str]:
    """Return the catalog function names, including ``and``, ``or`` and ``not``."""
    return frozenset(_FUNCTIONS)


def function_args(name: str) -> dict[str, dict[str, Any]]:
    """Return ``{arg: {kind, required}}`` for a catalog function, or ``{}``."""
    entry = _FUNCTIONS.get(name)
    if not isinstance(entry, dict):
        return {}
    raw = entry.get("args")
    if not isinstance(raw, dict):
        return {}
    specs: dict[str, dict[str, Any]] = {}
    for arg, spec in raw.items():
        specs[arg] = _normalize_arg_spec(spec)
    return specs


def _normalize_arg_spec(spec: object) -> dict[str, Any]:
    if isinstance(spec, str):
        return {"kind": spec, "required": False}
    if isinstance(spec, dict) and isinstance(spec.get("kind"), str):
        return {"kind": spec["kind"], "required": spec.get("required") is True}
    return {"kind": "", "required": False}


def validate_props(component: object) -> list[Problem]:
    """Check one card component against the ruling catalog.

    ``id``, ``component`` and ``action`` are not catalog props. Paths are the
    prop names, matching TypeScript ``validateProps``.
    """
    errors: list[Problem] = []
    if not _is_record(component):
        errors.append(
            Problem(
                "unknown_component",
                "component",
                f'Unknown component "{component}"',
            )
        )
        return errors

    component_name = (
        component["component"] if isinstance(component.get("component"), str) else str(component.get("component"))
    )
    spec = _COMPONENTS.get(component_name) if isinstance(component_name, str) else None
    if spec is None:
        errors.append(
            Problem(
                "unknown_component",
                "component",
                f'Unknown component "{component_name}"',
            )
        )
        return errors

    props = spec.get("props") if isinstance(spec, dict) else None
    if not isinstance(props, dict):
        props = {}

    component_id = component["id"] if isinstance(component.get("id"), str) else str(component.get("id") or "")

    for key in component:
        if key in _RESERVED_KEYS:
            continue
        prop_spec = props.get(key) if isinstance(key, str) else None
        if not isinstance(prop_spec, dict):
            errors.append(
                Problem(
                    "bad_props",
                    str(key),
                    f'Component "{component_id}" has unknown prop "{key}"',
                )
            )
            continue
        kind = prop_spec.get("kind")
        kind_error = _check_kind(component_id, str(key), kind, component[key])
        if kind_error is not None:
            errors.append(kind_error)

    for prop, prop_spec in props.items():
        if isinstance(prop_spec, dict) and prop_spec.get("required") is True and prop not in component:
            errors.append(
                Problem(
                    "bad_props",
                    prop,
                    f'Component "{component_id}" is missing required prop "{prop}"',
                )
            )

    return errors


def _check_kind(component_id: str, prop: str, kind: object, value: object) -> Problem | None:
    if kind in ("dynamicString", "dynamicBoolean", "dynamicValue"):
        if _is_path_trap(value):
            return _bad_props(
                prop,
                f'Component "{component_id}" prop "{prop}" uses {{path}} without @path; bind with {{"@path": "..."}}',
            )

    if kind == "dynamicValue":
        if _is_record(value) and ("@path" in value or "@call" in value):
            if _is_well_formed_binding(value) or _is_well_formed_call(value):
                return None
            return _bad_props(
                prop,
                f'Component "{component_id}" prop "{prop}" must be a well-formed binding or call',
            )
        return None

    if kind == "dynamicString":
        if isinstance(value, str) or _is_well_formed_binding(value) or _is_well_formed_call(value):
            return None
        return _bad_props(
            prop,
            f'Component "{component_id}" prop "{prop}" must be a string, binding or call',
        )

    if kind == "dynamicBoolean":
        if isinstance(value, bool) or _is_well_formed_binding(value) or _is_well_formed_call(value):
            return None
        return _bad_props(
            prop,
            f'Component "{component_id}" prop "{prop}" must be a boolean, binding or call',
        )

    if kind == "dynamicBooleanList":
        if _is_dynamic_boolean_list(value):
            return None
        return _bad_props(
            prop,
            f'Component "{component_id}" prop "{prop}" must be a boolean list, binding or call list',
        )

    if kind == "componentId":
        if isinstance(value, str) and value != "":
            return None
        return _bad_props(
            prop,
            f'Component "{component_id}" prop "{prop}" must be a non-empty string',
        )

    if kind == "childList":
        if _is_child_list(value):
            return None
        return _bad_props(prop, f'Component "{component_id}" prop "{prop}" must be a child list')

    if kind == "string":
        if isinstance(value, str):
            return None
        return _bad_props(prop, f'Component "{component_id}" prop "{prop}" must be a string')

    if kind == "number":
        if _is_number(value):
            return None
        return _bad_props(prop, f'Component "{component_id}" prop "{prop}" must be a number')

    if kind == "boolean":
        if isinstance(value, bool):
            return None
        return _bad_props(prop, f'Component "{component_id}" prop "{prop}" must be a boolean')

    if kind == "stringList":
        if _is_string_list(value):
            return None
        return _bad_props(prop, f'Component "{component_id}" prop "{prop}" must be a string array')

    if kind == "action":
        if _is_action(value):
            return None
        return _bad_props(prop, f'Component "{component_id}" prop "{prop}" must be an action')

    return _bad_props(prop, f'Component "{component_id}" prop "{prop}" has an unknown kind')


def _bad_props(path: str, message: str) -> Problem:
    return Problem("bad_props", path, message)


def _is_record(value: object) -> bool:
    return isinstance(value, dict)


def _is_well_formed_binding(value: object) -> bool:
    return _is_record(value) and isinstance(value.get("@path"), str)


def _is_well_formed_call(value: object) -> bool:
    if not _is_record(value) or not isinstance(value.get("@call"), str):
        return False
    if "args" in value and value["args"] is not None and not _is_record(value["args"]):
        return False
    return True


def _is_path_trap(value: object) -> bool:
    return _is_record(value) and "path" in value and "@path" not in value


def _is_child_list(value: object) -> bool:
    if isinstance(value, list):
        return all(isinstance(entry, str) for entry in value)
    return _is_record(value) and isinstance(value.get("componentId"), str)


def _is_string_list(value: object) -> bool:
    return isinstance(value, list) and all(isinstance(entry, str) for entry in value)


def _is_dynamic_boolean_list(value: object) -> bool:
    if not isinstance(value, list):
        return False
    for entry in value:
        if isinstance(entry, bool) or _is_well_formed_binding(entry) or _is_well_formed_call(entry):
            continue
        return False
    return True


def _is_action(value: object) -> bool:
    if isinstance(value, str):
        return True
    if not _is_record(value):
        return False
    if isinstance(value.get("name"), str):
        return True
    event = value.get("event")
    return _is_record(event) and isinstance(event.get("name"), str)


def _is_number(value: object) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    if isinstance(value, float) and not math.isfinite(value):
        return False
    return True

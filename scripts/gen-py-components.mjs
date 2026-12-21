// Generate python/doquet/v2/components.py from src/ruling/v2/catalog.json.
// Import generatePyComponents() for the byte-equality check; run this file to write.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PATH = join(ROOT, "src", "ruling", "v2", "catalog.json");
const OUT_PATH = join(ROOT, "python", "doquet", "v2", "components.py");

const PY_KEYWORDS = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
]);

const KIND_TYPES = {
  string: "str",
  number: "int | float",
  boolean: "bool",
  dynamicString: "str | dict",
  dynamicBoolean: "bool | dict",
  dynamicValue: "Any",
  dynamicBooleanList: "list[Any]",
  componentId: "Node | str",
  childList: "list[Node]",
  action: "str | dict",
  stringList: "list[str]",
};

function pyArgName(name) {
  if (PY_KEYWORDS.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return `${name}_`;
  }
  return name;
}

function pyType(kind, required) {
  const base = KIND_TYPES[kind];
  if (base === undefined) {
    throw new Error(`unknown catalog kind ${kind}`);
  }
  return required ? base : `${base} | None`;
}

function emitFunction(name, props) {
  const entries = Object.entries(props);
  const lines = [];
  if (entries.length === 0) {
    lines.push(`def ${name}() -> Node:`);
    lines.push(`    return Node("${name}", {})`);
    return lines.join("\n");
  }
  lines.push(`def ${name}(`);
  lines.push("    *,");
  for (const [prop, spec] of entries) {
    const required = spec.required === true;
    const arg = pyArgName(prop);
    const typed = pyType(spec.kind, required);
    lines.push(required ? `    ${arg}: ${typed},` : `    ${arg}: ${typed} = None,`);
  }
  lines.push(") -> Node:");
  lines.push("    props: dict[str, Any] = {}");
  for (const [prop, spec] of entries) {
    const arg = pyArgName(prop);
    if (spec.required === true) {
      lines.push(`    props["${prop}"] = ${arg}`);
    } else {
      lines.push(`    if ${arg} is not None:`);
      lines.push(`        props["${prop}"] = ${arg}`);
    }
  }
  lines.push(`    return Node("${name}", props)`);
  return lines.join("\n");
}

export function generatePyComponents() {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, "utf8"));
  const names = Object.keys(catalog.components);
  const parts = [
    '"""Generated — do not edit. Produced by scripts/gen-py-components.mjs."""',
    "",
    "from __future__ import annotations",
    "",
    "from typing import Any",
    "",
    "from doquet.v2.build import Node",
    "",
    `__all__ = [${names.map((name) => `"${name}"`).join(", ")}]`,
    "",
  ];
  for (const name of names) {
    const spec = catalog.components[name];
    const props = spec && typeof spec.props === "object" && spec.props !== null ? spec.props : {};
    parts.push("");
    parts.push(emitFunction(name, props));
    parts.push("");
  }
  return `${parts.join("\n").replace(/\n+$/, "")}\n`;
}

if (import.meta.main) {
  writeFileSync(OUT_PATH, generatePyComponents());
}
